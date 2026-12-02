import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseline = 'd52a019e83e35bfdf5d692d56395ca209aba3396';
const branch = runGit(['branch', '--show-current']).trim();
assert.equal(branch, 'feature/custom-order-whatsapp', 'Release work must stay on the custom-order feature branch.');
assert.equal(runGit(['merge-base', '--is-ancestor', baseline, 'HEAD'], { allowFailure: true }).status, 0,
  'The stable release baseline must be an ancestor of this feature branch.');

const expectedReleasePaths = new Set([
  'index.html', 'js/app.js', 'js/homepage-content.js', 'scripts/build-preview.mjs', 'package.json',
  'css/custom-order-page.css', 'js/custom-order-page.js', 'js/custom-order-message.js',
  'public/images/custom-order-light.webp', 'public/images/custom-order-dark.webp',
  'public/images/custom-order-background-light.webp', 'public/images/custom-order-background-dark.webp',
  'qa/release-source-audit.mjs', 'qa/release-preview-smoke.mjs'
]);
const preservedUntrackedArtifacts = new Set([
  'dist/',
  'public/images/custom-order-desktop-dark.jpg',
  'public/images/custom-order-desktop-light.jpg'
]);
const trackedChanges = runGit(['diff', '--name-only', baseline, '--']).split(/\r?\n/).filter(Boolean);
const stagedChanges = runGit(['diff', '--cached', '--name-only', baseline, '--']).split(/\r?\n/).filter(Boolean);
const untracked = runGit(['ls-files', '--others', '--exclude-standard']).split(/\r?\n/).filter(Boolean);
const untrackedGroups = untracked.map(file => file.startsWith('dist/') ? 'dist/' : file);
const changedPaths = [...new Set([...trackedChanges, ...stagedChanges, ...untrackedGroups])];
const unexpectedPaths = changedPaths.filter(file => !expectedReleasePaths.has(file) && !preservedUntrackedArtifacts.has(file));
assert.deepEqual(unexpectedPaths, [], 'Unexpected changed files are outside the reviewed release scope.');

for (const protectedPath of [
  'js/auth.js', 'js/services/auth-service.js', 'js/api.js', 'js/config.js', 'js/security.js',
  'js/services/storage-service.js', 'js/services/order-service.js', 'vercel.json'
]) {
  const result = spawnSync('git', ['diff', '--quiet', baseline, '--', protectedPath], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `Protected integration/security file changed: ${protectedPath}`);
}

const html = await readFile(path.join(root, 'index.html'), 'utf8');
const customPage = await readFile(path.join(root, 'js/custom-order-page.js'), 'utf8');
const formCss = await readFile(path.join(root, 'css/custom-order-page.css'), 'utf8');
const app = await readFile(path.join(root, 'js/app.js'), 'utf8');
const auth = await readFile(path.join(root, 'js/auth.js'), 'utf8');
const authService = await readFile(path.join(root, 'js/services/auth-service.js'), 'utf8');
const api = await readFile(path.join(root, 'js/api.js'), 'utf8');

assert.match(html, /id="customOrderPage"/);
assert.match(html, /id="customOrderForm"/);
assert.match(html, /id="customOrderImage"[^>]*accept="image\/jpeg,image\/png,image\/webp"/);
assert.match(html, /id="customOrderDescription"[^>]*maxlength="500"/);
assert.match(html, /id="heroSecondaryCta">Özəl sifariş ver<\/a>/);
assert.match(html, /Created by Bağırov/);
assert.match(html, /https:\/\/www\.instagram\.com\/baghir0v\.n\//);
assert.match(customPage, /MAX_IMAGE_BYTES = 10 \* 1024 \* 1024/);
assert.match(customPage, /ALLOWED_IMAGE_TYPES = new Set\(\['image\/jpeg', 'image\/png', 'image\/webp'\]\)/);
assert.match(customPage, /file\.slice\(0, 12\)\.arrayBuffer\(\)/);
assert.match(customPage, /URL\.createObjectURL\(file\)/);
assert.match(customPage, /URL\.revokeObjectURL\(objectUrl\)/);
assert.match(customPage, /fileName\.textContent/);
assert.doesNotMatch(customPage, /\.innerHTML\s*=/, 'User-controlled custom-order values must not be rendered with innerHTML.');
assert.match(customPage, /noopener noreferrer/);
assert.match(customPage, /nümunə şəklini söhbətdə ayrıca əlavə edin/);
assert.match(auth, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
assert.match(auth, /captchaToken/);
assert.match(authService, /options:\s*\{\s*captchaToken\s*\}/);
assert.match(api, /body\.captchaToken/);
assert.match(formCss, /html\[data-theme="dark"\]/);
assert.match(formCss, /html:not\(\[data-theme="dark"\]\)/);
assert.match(app, /initCustomOrderPage\(\)/);

const moduleUrl = pathToFileURL(path.join(root, 'js/custom-order-message.js')).href;
const { buildCustomOrderWhatsAppUrl } = await import(moduleUrl);
const craftedName = '<img src=x onerror=alert(1)>\n müştəri\u0000';
const validOrderUrl = buildCustomOrderWhatsAppUrl({
  name: craftedName,
  phoneNumber: '+994 50 123 45 67',
  product: 'other',
  otherProduct: 'Hədiyyə\nqutusu',
  description: 'x'.repeat(510),
  hasImage: true
}, '+994 50 123 45 67');
assert.ok(validOrderUrl, 'Valid WhatsApp order data must produce a URL.');
const orderUrl = new URL(validOrderUrl);
assert.equal(orderUrl.hostname, 'wa.me');
assert.equal(orderUrl.pathname, '/994501234567');
const message = orderUrl.searchParams.get('text') || '';
assert.ok(message.includes('Ad və soyad: <img src=x onerror=alert(1)> müştəri'));
assert.ok(message.includes('Məhsul: Hədiyyə qutusu'));
assert.ok(message.includes('x'.repeat(500)));
assert.ok(!message.includes('x'.repeat(501)));
assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message));
assert.ok(!validOrderUrl.includes('<img'), 'User text must be URL-encoded before handoff.');
assert.ok(message.includes('Nümunə şəklini WhatsApp söhbətində ayrıca əlavə edəcəyəm.'));
assert.equal(buildCustomOrderWhatsAppUrl({ name: '', product: '', description: '' }, '+994501234567'), null);
assert.equal(buildCustomOrderWhatsAppUrl({ name: 'Test', product: 'Fincan', description: 'İstək' }, 'javascript:alert(1)'), null);

let tempRoot = '';
try {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'f1studio-release-source-'));
  assert.ok(tempRoot.startsWith(path.resolve(os.tmpdir()) + path.sep), 'Temporary audit copy must stay within the system temp directory.');
  await cp(root, tempRoot, {
    recursive: true,
    filter(source) {
      if (source === root) return true;
      const relative = path.relative(root, source).replace(/\\/g, '/');
      if (!relative || relative.startsWith('../')) return true;
      const segments = relative.split('/');
      if (segments.some(segment => ['.git', 'dist', 'node_modules', '.vercel', 'qa', 'screenshots', 'test-results'].includes(segment))) return false;
      if (segments.some(segment => /^\.env(?:\.|$)/i.test(segment))) return false;
      if (/\.(?:sql|bak|backup|pem|key)$/i.test(relative)) return false;
      if (/^(?:PRODUCTION-GATE|SECURITY-README)\.md$/i.test(relative)) return false;
      try { return !lstatSync(source).isSymbolicLink(); } catch { return false; }
    }
  });

  const build = spawnSync(process.execPath, ['scripts/build-preview.mjs'], {
    cwd: tempRoot, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024
  });
  if (build.status !== 0) {
    const tail = `${build.stdout || ''}\n${build.stderr || ''}`.trim().split(/\r?\n/).slice(-24).join('\n');
    throw new Error(`Isolated allowlist build failed.\n${tail}`);
  }
  assert.match(build.stdout, /Static output audit: PASS/);
  assert.match(build.stdout, /Secret-pattern scan: PASS/);
  const outputRoot = path.join(tempRoot, 'dist');
  const outputFiles = await listFiles(outputRoot);
  assert.equal(outputFiles.length, 93, 'Built public output count must match the reviewed allowlist.');
  for (const forbidden of outputFiles.filter(file => /(?:^|\/)(?:qa|tools|\.env|.*\.sql|PRODUCTION-GATE\.md|SECURITY-README\.md)(?:\/|$)/i.test(file))) {
    assert.fail(`Internal or audit material entered the public build: ${forbidden}`);
  }
  const scanExtensions = /\.(?:html|js|css|svg|txt)$/i;
  const secretPatterns = [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
    /\bsb_secret_[A-Za-z0-9_-]{16,}/,
    /(?:SUPABASE_SERVICE_ROLE_KEY|service_role|service-role)\s*[:=]\s*["']?\s*(?:eyJ|sb_secret_|[A-Za-z0-9_-]{32,})/i,
    /(?:VERCEL_TOKEN|TURNSTILE_SECRET_KEY|CLOUDFLARE_API_TOKEN|SUPABASE_ACCESS_TOKEN|AWS_SECRET_ACCESS_KEY)\s*[:=]\s*["'][^"']{8,}["']/i
  ];
  for (const file of outputFiles.filter(item => scanExtensions.test(item))) {
    const text = await readFile(path.join(outputRoot, file), 'utf8');
    assert.ok(!secretPatterns.some(pattern => pattern.test(text)), `Potential secret in public output: ${file}`);
  }
  for (const asset of [
    'public/images/custom-order-light.webp', 'public/images/custom-order-dark.webp',
    'public/images/custom-order-background-light.webp', 'public/images/custom-order-background-dark.webp'
  ]) {
    const bytes = await readFile(path.join(outputRoot, asset));
    assert.ok(bytes.length > 1000, `Image asset is unexpectedly small: ${asset}`);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', `Invalid WebP header: ${asset}`);
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', `Invalid WebP signature: ${asset}`);
  }
  console.log('PASS: isolated static allowlist build (93 public files); QA, SQL, internal documents, and secrets excluded.');
  console.log('PASS: four custom-order WebP assets are present and correctly encoded.');
} finally {
  if (tempRoot) {
    const safeTempRoot = path.resolve(tempRoot);
    if (!safeTempRoot.startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(safeTempRoot).startsWith('f1studio-release-source-')) {
      throw new Error('Refusing to remove an unexpected temporary path.');
    }
    await rm(safeTempRoot, { recursive: true, force: true });
  }
}

console.log('PASS: release branch/path scope, protected auth/API/Supabase/security files unchanged.');
console.log('PASS: WhatsApp payload validation, normalization, encoding, XSS-safe handoff, and sample-image notice.');
console.log('PASS: CAPTCHA token plumbing remains present; no CAPTCHA or security settings changed.');
console.log(`INFO: preserved local-only artifacts excluded from release: ${[...preservedUntrackedArtifacts].join(', ')}.`);

function runGit(args, { allowFailure = false } = {}) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (!allowFailure && result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.stdout || '').trim()}`);
  return allowFailure ? result : (result.stdout || '');
}

async function listFiles(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Symlink found in isolated output: ${relative}`);
    if (entry.isDirectory()) files.push(...await listFiles(path.join(directory, entry.name), relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files.sort();
}
