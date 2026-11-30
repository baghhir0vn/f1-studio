import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const previewUrl = process.env.F1_PREVIEW_URL || 'https://f1studio-70dxqwt34-nurlanbagirov834-7802.vercel.app';
const productionUrl = process.env.F1_PRODUCTION_URL || 'https://f1studio-nine.vercel.app';
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configSource = await readFile(path.join(sourceRoot, 'js/config.js'), 'utf8');
const supabaseUrl = configSource.match(/const SUPABASE_URL\s*=\s*["']([^"']+)["']/)?.[1];
const publishableKey = configSource.match(/const SUPABASE_PUBLISHABLE_KEY\s*=\s*["']([^"']+)["']/)?.[1];
assert.ok(supabaseUrl && publishableKey, 'Supabase public connection settings are not present in the expected source file.');
const createOrderRpcUrl = `${supabaseUrl}/rest/v1/rpc/create_order`;
assert.equal(new URL(previewUrl).protocol, 'https:');
assert.match(new URL(previewUrl).hostname, /vercel\.app$/);
assert.equal(new URL(productionUrl).hostname, 'f1studio-nine.vercel.app');

const { chromium } = await loadPlaywright();
const executablePath = process.env.F1_CHROME_EXECUTABLE;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
const previewPage = await context.newPage();
previewPage.setDefaultTimeout(15000);

const errors = [];
const sameOriginResourceFailures = [];
const supabaseReads = [];
const supabaseWrites = [];
const resourceStatuses = new Map();
let whatsappHandoff = '';
let orderRpcProbeActive = false;
let orderRpcPayload = null;
let expectedRpcAbortErrors = 0;

previewPage.on('pageerror', error => errors.push(error.message));
previewPage.on('console', message => {
  if (message.type() === 'error') {
    if (/Content Security Policy directive .*frame-ancestors.*ignored/i.test(message.text())) return;
    if (/net::ERR_BLOCKED_BY_CLIENT/i.test(message.text()) && expectedRpcAbortErrors > 0) {
      expectedRpcAbortErrors -= 1;
      return;
    }
    errors.push(message.text().slice(0, 200));
  }
});
previewPage.on('response', response => {
  const request = response.request();
  const url = new URL(response.url());
  const method = request.method().toUpperCase();
  if (/\.supabase\.co$/i.test(url.hostname)) {
    const record = { status: response.status(), method, path: url.pathname };
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) supabaseReads.push(record);
  }
  if (url.origin === new URL(previewUrl).origin && ['script', 'stylesheet', 'image'].includes(request.resourceType())) {
    resourceStatuses.set(`${request.resourceType()}:${url.pathname}`, response.status());
    if (response.status() >= 400) sameOriginResourceFailures.push(`${request.resourceType()} ${url.pathname} ${response.status()}`);
  }
});
previewPage.on('request', request => {
  const url = new URL(request.url());
  const method = request.method().toUpperCase();
  if (/\.supabase\.co$/i.test(url.hostname) && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    if (orderRpcProbeActive && request.url().split('?')[0] === createOrderRpcUrl) return;
    supabaseWrites.push({ method, path: url.pathname });
  }
});
previewPage.on('requestfailed', request => {
  try {
    const url = new URL(request.url());
    if (url.origin === new URL(previewUrl).origin && ['script', 'stylesheet', 'image'].includes(request.resourceType())) {
      sameOriginResourceFailures.push(`${request.resourceType()} ${url.pathname} failed`);
    }
  } catch {}
});
await context.route('https://wa.me/**', async route => {
  whatsappHandoff = route.request().url();
  await route.abort('blockedbyclient');
});
await context.route(createOrderRpcUrl, async route => {
  if (!orderRpcProbeActive) return route.continue();
  orderRpcPayload = route.request().postDataJSON();
  expectedRpcAbortErrors += 1;
  await route.abort('blockedbyclient');
});

try {
  const response = await previewPage.goto(`${previewUrl}/#custom-order`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  assert.ok(response && response.status() === 200, `Preview document did not return 200 (${response?.status() ?? 'no response'}).`);
  const securityHeaders = response.headers();
  assert.match(securityHeaders['content-security-policy'] || '', /default-src 'self'/,
    'Preview Content-Security-Policy is missing or weaker than the configured policy.');
  assert.equal(securityHeaders['x-frame-options'], 'DENY', 'Preview X-Frame-Options header is missing.');
  assert.equal(securityHeaders['x-content-type-options'], 'nosniff', 'Preview nosniff header is missing.');
  assert.match(securityHeaders['strict-transport-security'] || '', /max-age=31536000/,
    'Preview HSTS header is missing.');
  assert.equal(securityHeaders['referrer-policy'], 'strict-origin-when-cross-origin',
    'Preview Referrer-Policy header is missing.');
  console.log('PASS: Preview CSP, framing, MIME-sniffing, HSTS, and referrer security headers.');
  await assertPreviewMatchesSource();
  await previewPage.locator('#customOrderPage[aria-hidden="false"]').waitFor({ state: 'visible' });
  await previewPage.waitForFunction(() => window.f1CustomOrderSettingsReady && typeof window.f1CustomOrderSettingsReady.then === 'function', null, { timeout: 10000 });
  const settingsResult = await previewPage.evaluate(() => Promise.race([
    window.f1CustomOrderSettingsReady.then(() => 'settled'),
    new Promise(resolve => setTimeout(() => resolve('timeout'), 15000))
  ]));
  assert.equal(settingsResult, 'settled', 'Store settings read did not settle.');
  await previewPage.waitForFunction(() => !document.querySelector('#customOrderSubmit')?.disabled, null, { timeout: 5000 });
  await previewPage.waitForLoadState('load', { timeout: 30000 });
  const timing = await previewPage.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const localResources = performance.getEntriesByType('resource').filter(entry => entry.name.startsWith(location.origin));
    return {
      domContentLoadedMs: Math.round(nav?.domContentLoadedEventEnd || 0),
      loadMs: Math.round(nav?.loadEventEnd || 0),
      localResourceCount: localResources.length,
      localBytes: localResources.reduce((sum, entry) => sum + (entry.encodedBodySize || 0), 0)
    };
  });
  assert.ok(timing.domContentLoadedMs > 0 && timing.domContentLoadedMs < 20000,
    `Preview DOM load time exceeded the release smoke threshold (${timing.domContentLoadedMs}ms).`);
  assert.ok(timing.loadMs > 0 && timing.loadMs < 30000,
    `Preview resource load time exceeded the release smoke threshold (${timing.loadMs}ms).`);
  assert.ok(timing.localResourceCount > 10 && timing.localBytes > 100000,
    'Expected local CSS, JavaScript, and image resources were not downloaded.');
  console.log('PASS: Preview route and store WhatsApp settings load.');
  console.log(`PASS: resource/performance smoke (${timing.localResourceCount} local resources, ${timing.localBytes} bytes, ${timing.loadMs}ms load).`);

  for (const theme of ['light', 'dark']) {
    await setTheme(previewPage, theme);
    const width = theme === 'light' ? 1440 : 1280;
    await previewPage.setViewportSize({ width, height: 900 });
    const image = await previewPage.evaluate(() => getComputedStyle(document.body).backgroundImage);
    assert.ok(image.includes(`custom-order-background-${theme}.webp`), `${theme} theme background was not loaded.`);
  }
  await setTheme(previewPage, 'light');

  const viewportCases = [
    [320, 640], [360, 740], [375, 812], [390, 844], [412, 915], [430, 932], [768, 1024],
    [900, 900], [901, 900], [1280, 720], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440], [3840, 2160]
  ];
  for (const [width, height] of viewportCases) {
    await previewPage.setViewportSize({ width, height });
    const layout = await previewPage.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      page: Math.round(document.querySelector('#customOrderPage').getBoundingClientRect().width)
    }));
    assert.ok(layout.document <= layout.viewport + 1 && layout.body <= layout.viewport + 1,
      `Horizontal overflow at ${width}px: document=${layout.document}, body=${layout.body}.`);
    assert.ok(layout.page <= layout.viewport + 1, `Custom-order page exceeds viewport at ${width}px.`);
  }
  console.log('PASS: Light Mode responsive layout has no horizontal overflow at 320–3840px viewports.');

  await previewPage.setViewportSize({ width: 1440, height: 960 });
  const desktopRects = await previewPage.evaluate(() => {
    const copy = document.querySelector('.custom-order-visual-copy')?.getBoundingClientRect();
    const form = document.querySelector('.custom-order-form-card')?.getBoundingClientRect();
    return { copyRight: copy?.right ?? 0, copyBottom: copy?.bottom ?? 0, formLeft: form?.left ?? 0, formTop: form?.top ?? 0 };
  });
  assert.ok(desktopRects.copyRight <= desktopRects.formLeft + 2 || desktopRects.copyBottom <= desktopRects.formTop + 2,
    'Desktop custom-order text and form card overlap.');
  assert.ok((resourceStatuses.get('image:/public/images/custom-order-background-light.webp') || 0) === 200,
    'Light desktop background asset did not load over HTTP.');
  assert.ok((resourceStatuses.get('image:/public/images/custom-order-background-dark.webp') || 0) === 200,
    'Dark desktop background asset did not load over HTTP.');

  await previewPage.locator('#customOrderProduct').selectOption('other');
  assert.equal(await previewPage.locator('.custom-order-other-field').isVisible(), true);
  assert.equal(await previewPage.locator('#customOrderOther').getAttribute('required'), '');
  await previewPage.locator('#customOrderOther').fill('Fərdi hədiyyə');
  await previewPage.locator('#customOrderProduct').selectOption({ label: 'Fərdi fincan' });
  assert.equal(await previewPage.locator('.custom-order-other-field').isVisible(), false);
  assert.equal(await previewPage.locator('#customOrderOther').inputValue(), '');

  const description = previewPage.locator('#customOrderDescription');
  await description.fill('x'.repeat(510));
  assert.equal((await description.inputValue()).length, 500, 'Description maxlength is not enforced by the browser.');
  assert.equal(await previewPage.locator('#customOrderCounter').innerText(), '500 / 500');
  await description.fill('Taxta rəng, ölçü 12 sm və qısa yazı.');

  const imageInput = previewPage.locator('#customOrderImage');
  await imageInput.setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await previewPage.getByText('Yalnız JPG, PNG və WEBP şəkilləri qəbul olunur.').waitFor();
  await imageInput.setInputFiles({ name: 'oversize.png', mimeType: 'image/png', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await previewPage.getByText('Şəklin ölçüsü 10 MB-dan çox ola bilməz.').waitFor();
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/n0cAAAAASUVORK5CYII=', 'base64');
  await imageInput.setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: tinyPng });
  await previewPage.locator('#customOrderImagePreview:not([hidden])').waitFor();
  await previewPage.waitForFunction(() => document.querySelector('#customOrderPreviewImage')?.naturalWidth > 0, null, { timeout: 5000 });
  assert.equal(await previewPage.locator('#customOrderFileName').innerText(), 'sample.png');
  await previewPage.locator('#customOrderRemoveImage').click();
  assert.equal(await previewPage.locator('#customOrderImagePreview').isVisible(), false);
  assert.equal(await imageInput.inputValue(), '');
  console.log('PASS: product/other validation, 500-character cap, image signature/10MB checks, preview, and removal.');

  await previewPage.locator('#customOrderProduct').selectOption({ label: 'Fərdi fincan' });
  await description.fill('Rəngi və ölçünü dəqiqləşdirmək istəyirəm.');
  await previewPage.locator('#customOrderName').fill('<img src=x onerror=alert(1)> Test');
  await previewPage.locator('#customOrderPhone').fill('+994 50 111 22 33');
  await imageInput.setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: tinyPng });
  await previewPage.locator('#customOrderImagePreview:not([hidden])').waitFor();
  const popupPromise = previewPage.waitForEvent('popup', { timeout: 4000 }).catch(() => null);
  await previewPage.locator('#customOrderSubmit').click();
  const popup = await popupPromise;
  await previewPage.getByText('WhatsApp açılır. Seçdiyiniz nümunə şəklini söhbətdə ayrıca əlavə edin.').waitFor();
  assert.ok(whatsappHandoff, 'The form did not produce an intercepted WhatsApp handoff.');
  const handoff = new URL(whatsappHandoff);
  assert.equal(handoff.hostname, 'wa.me');
  assert.ok(/^\d{8,15}$/.test(handoff.pathname.slice(1)), 'The configured WhatsApp destination is invalid.');
  const handoffMessage = handoff.searchParams.get('text') || '';
  assert.ok(handoffMessage.includes('Ad və soyad: <img src=x onerror=alert(1)> Test'));
  assert.ok(handoffMessage.includes('Məhsul: Fərdi fincan'));
  assert.ok(handoffMessage.includes('Sifarişin təsviri: Rəngi və ölçünü dəqiqləşdirmək istəyirəm.'));
  assert.ok(handoffMessage.includes('Nümunə şəklini WhatsApp söhbətində ayrıca əlavə edəcəyəm.'));
  assert.equal(await previewPage.locator('#customOrderForm img[onerror]').count(), 0, 'Form data was injected into the DOM.');
  if (popup) await popup.close().catch(() => {});
  console.log('PASS: WhatsApp handoff contains encoded form data and image note; external handoff was intercepted, not sent.');

  await previewPage.evaluate(() => { location.hash = '#products'; });
  await previewPage.waitForFunction(() => document.querySelectorAll('#grid .product').length > 0, null, { timeout: 15000 });
  assert.ok(await previewPage.locator('#categories .cat').count() > 0, 'Read-only catalog load did not produce categories.');
  const customizable = previewPage.locator('#grid .product').filter({ has: previewPage.locator('.custom-pill') }).first();
  if (await customizable.count()) {
    await customizable.click();
    await previewPage.waitForFunction(() => document.querySelector('#productModal')?.classList.contains('open'));
    await previewPage.locator('#modalCustomizeBtn').click();
    await previewPage.waitForFunction(() => document.querySelector('#customModal')?.classList.contains('open'));
    assert.ok(await previewPage.locator('#customModal').isVisible(), 'Existing product customization did not open.');
    await previewPage.locator('#customModal [data-action="addDesignText"]').first().click();
    await previewPage.locator('#customText').fill('Release smoke dizaynı');
    await previewPage.locator('#customSubmitBtn').click();
    await previewPage.waitForFunction(() => document.querySelector('#modal')?.classList.contains('open'));
    assert.equal(await previewPage.locator('#customModal').evaluate(element => element.classList.contains('open')), false);
    assert.equal(await previewPage.locator('#cartItems .cart-item').count(), 1,
      'Product customization did not add the local test item to the cart.');
  } else {
    assert.fail('No customizable catalog item was available for a read-only UI check.');
  }
  orderRpcProbeActive = true;
  const orderProbeResult = await previewPage.evaluate(async () => {
    const { orderService } = await import('./js/services/order-service.js');
    try {
      await orderService.create({
        items: [{ productId: 1, qty: 1 }],
        customer: { name: 'Release smoke', phone: '+994501112233', email: '' },
        delivery: 'pickup', address: '', addressUnknown: false, giftWrap: false
      });
      return 'resolved';
    } catch (error) {
      return String(error?.message || error);
    }
  });
  orderRpcProbeActive = false;
  assert.ok(orderRpcPayload, `Valid order did not reach the expected create_order RPC payload (result: ${orderProbeResult}).`);
  assert.equal(orderRpcPayload.p_items?.[0]?.productId, 1);
  assert.equal(orderRpcPayload.p_items?.[0]?.qty, 1);
  assert.equal(orderRpcPayload.p_customer_name, 'Release smoke');
  assert.equal(orderRpcPayload.p_delivery, 'pickup');
  assert.ok(orderProbeResult !== 'resolved', 'Intercepted RPC unexpectedly resolved as a persisted order.');
  console.log('PASS: valid checkout request builds the create_order RPC payload; network was intercepted before Supabase, so no order was created.');
  await previewPage.locator('#modal [data-action="checkout"]').click();
  await previewPage.waitForFunction(() => document.querySelector('#orderForm')?.style.display !== 'none');
  const checkoutPopups = [];
  previewPage.on('popup', popup => checkoutPopups.push(popup));
  await previewPage.locator('#modal [data-action="checkout"]').click();
  await previewPage.waitForTimeout(250);
  assert.equal(await previewPage.locator('#cartItems .cart-item').count(), 1,
    'Invalid checkout data unexpectedly cleared the cart.');
  assert.equal(checkoutPopups.length, 0, 'Invalid checkout data unexpectedly opened a WhatsApp popup.');
  assert.deepEqual(supabaseWrites, [], 'Invalid checkout data unexpectedly wrote to Supabase.');
  await previewPage.locator('#modal [data-action="closeCart"]').click();
  await previewPage.locator('[data-action="toggleChat"]').first().click();
  await previewPage.waitForFunction(() => document.querySelector('#chatBox')?.classList.contains('open'));
  assert.ok((await previewPage.locator('#chatBody').innerText()).includes('Salam!'));
  await previewPage.locator('#chatBox [data-action="toggleChat"]').click();
  console.log('PASS: public product/category reads, product customization → local cart, invalid-checkout guard, and F1 Assistant open/close.');

  assert.ok(supabaseReads.some(item => item.status >= 200 && item.status < 300 && item.path.endsWith('/products')),
    'Supabase public catalog GET was not successful.');
  assert.ok(supabaseReads.some(item => item.status >= 200 && item.status < 300 && item.path.endsWith('/site_settings')),
    'Supabase public site-settings GET was not successful.');
  const anonymousTableReads = await Promise.all(['profiles', 'orders'].map(async table => {
    const response = await context.request.get(`${supabaseUrl}/rest/v1/${table}?select=id&limit=1`, {
      headers: { apikey: publishableKey, Authorization: `Bearer ${publishableKey}` }
    });
    const body = await response.json().catch(() => null);
    return { table, status: response.status(), rowCount: Array.isArray(body) ? body.length : null };
  }));
  for (const result of anonymousTableReads) {
    assert.ok([200, 401, 403].includes(result.status),
      `Anonymous ${result.table} read returned an unexpected HTTP status (${result.status}).`);
    assert.ok(result.status !== 200 || result.rowCount === 0,
      `Anonymous ${result.table} read exposed at least one row.`);
  }
  console.log(`PASS: anonymous, read-only profiles/orders checks exposed no rows (${anonymousTableReads.map(x => `${x.table}=${x.status}/${x.rowCount ?? 'blocked'}`).join(', ')}).`);
  assert.deepEqual(supabaseWrites, [], 'A write request to Supabase occurred during the read-only test.');
  assert.deepEqual(sameOriginResourceFailures, [], 'A same-origin script, stylesheet, or image failed to load.');
  assert.deepEqual(errors, [], 'The preview produced uncaught JavaScript or console errors.');
  console.log(`PASS: ${supabaseReads.length} Supabase read-only response(s); no Supabase writes; no same-origin resource failures or uncaught browser errors.`);

  await verifyProductionTurnstile(context, productionUrl);
} finally {
  await context.close();
  await browser.close();
}

async function verifyProductionTurnstile(browserContext, origin) {
  const page = await browserContext.newPage();
  page.setDefaultTimeout(15000);
  const authPosts = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.hostname.endsWith('.supabase.co') && /\/auth\/v1\/(?:token|signup|recover)/.test(url.pathname) && !['GET', 'HEAD', 'OPTIONS'].includes(request.method().toUpperCase())) {
      authPosts.push(url.pathname);
    }
  });
  const response = await page.goto(`${origin}/#home`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  assert.ok(response && response.status() === 200, `Current Production page did not return 200 (${response?.status() ?? 'no response'}).`);
  await page.locator('[data-action="openLogin"]').first().click();
  await page.locator('#loginModal').waitFor({ state: 'visible' });
  await page.locator('[data-auth-element="captcha"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => typeof window.turnstile?.render === 'function', null, { timeout: 20000 });
  await page.waitForTimeout(1000);
  const challengeFrameLoaded = page.frames().some(frame => {
    try { return new URL(frame.url()).hostname === 'challenges.cloudflare.com'; } catch { return false; }
  });
  assert.ok(challengeFrameLoaded, 'Turnstile challenge frame did not load on the Production domain.');
  assert.doesNotMatch(await page.locator('#authCaptchaStatus').innerText(), /yüklənmədi|hazır deyil/i,
    'Production login form reports Turnstile as unavailable.');
  const script = await page.locator('script[data-f1-auth-turnstile="true"]').count();
  assert.ok(script > 0, 'Turnstile API was not loaded by the production login form.');
  assert.deepEqual(authPosts, [], 'The test unexpectedly submitted an authentication request.');
  await page.locator('#loginModal [data-action="closeLogin"]').click();
  await page.close();
  console.log('PASS: current Production Turnstile API and challenge frame load; no credentials entered and no auth request submitted.');
}

async function assertPreviewMatchesSource() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = [
    'index.html', 'js/app.js', 'js/homepage-content.js', 'css/custom-order-page.css',
    'js/custom-order-page.js', 'js/custom-order-message.js',
    'public/images/custom-order-light.webp', 'public/images/custom-order-dark.webp',
    'public/images/custom-order-background-light.webp', 'public/images/custom-order-background-dark.webp'
  ];
  for (const file of files) {
    const response = await fetch(`${previewUrl}/${file}`);
    assert.equal(response.status, 200, `Preview source asset failed to load: ${file}`);
    const localBytes = await readFile(path.join(root, file));
    const remoteBytes = new Uint8Array(await response.arrayBuffer());
    if (file.endsWith('.html')) {
      const removeVercelFeedback = text => text.replace(/<script async data-explicit-opt-in="true" data-deployment-id="[^"]+" src="https:\/\/vercel\.live\/_next-live\/feedback\/feedback\.js"><\/script>\r?\n?/, '');
      assert.equal(removeVercelFeedback(new TextDecoder().decode(remoteBytes)), removeVercelFeedback(localBytes.toString()),
        'Preview HTML differs from the current release source beyond Vercel-injected feedback markup.');
    } else {
      assert.deepEqual(Buffer.from(remoteBytes), localBytes, `Preview asset does not match source: ${file}`);
    }
  }
  console.log(`PASS: ${files.length} changed public source/assets match the approved Preview (excluding Vercel feedback injection).`);
}

async function setTheme(page, target) {
  const current = await page.locator('html').getAttribute('data-theme');
  if (current === target) return;
  await page.locator('#themeToggleBtn').click();
  await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, target);
}

async function loadPlaywright() {
  const customEntry = process.env.F1_PLAYWRIGHT_ENTRY;
  if (customEntry) return import(pathToFileURL(path.resolve(customEntry)).href);
  return import('playwright');
}
