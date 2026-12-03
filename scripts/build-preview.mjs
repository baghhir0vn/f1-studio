import { copyFile, mkdir, readdir, readFile, lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.resolve(root, "dist");
if (path.relative(root, dist) !== "dist") throw new Error("Unsafe dist output path.");
try {
  await lstat(dist);
  throw new Error("Refusing to overwrite an existing dist directory.");
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}
await mkdir(dist);

const rootFiles = [
  "index.html",
  "cat-1.jpg", "cat-2.jpg", "cat-3.jpg", "cat-4.jpg", "cat-5.jpg", "cat-6.jpg",
  "f1-logo.png", "hero-scene.jpg", "og-cover.png", "robot-icon.svg"
];
const cssFiles = [
  "css/about-page.css", "css/account-page.css", "css/admin-dashboard-refresh.css", "css/admin-scroll.css",
  "css/auth-redesign.css", "css/category-page.css", "css/chat-assistant.css", "css/f1-reference-alignment.css",
  "css/f1-reference-capture.css", "css/f1-reference-refresh.css", "css/hero-presentation.css",
  "css/order-delivery-info.css", "css/product-whatsapp.css", "css/styles.css", "css/custom-order-page.css"
];
const jsFiles = [
  "js/about-page.js", "js/account-page.js", "js/admin-customers.js", "js/admin-dashboard.js",
  "js/admin-orders.js", "js/admin-products.js", "js/admin-reviews.js", "js/admin-shared.js", "js/admin.js",
  "js/api.js", "js/app.js", "js/auth.js", "js/cart.js", "js/catalog.js", "js/category-page.js", "js/chat.js",
  "js/config.js", "js/customization.js", "js/design-studio.js", "js/design-templates.js", "js/events.js",
  "js/homepage-content.js", "js/legal.js", "js/modal.js", "js/motion.js", "js/product-whatsapp.js",
  "js/reference-mobile-dock.js", "js/reviews.js", "js/security.js", "js/services/auth-service.js",
  "js/services/customer-service.js", "js/services/design-file-validation.js", "js/services/newsletter-service.js",
  "js/services/order-service.js", "js/services/product-service.js", "js/services/profile-service.js",
  "js/services/query-utils.js", "js/services/realtime-service.js", "js/services/review-service.js",
  "js/services/site-settings-service.js", "js/services/storage-service.js", "js/site-settings.js",
  "js/state.js", "js/ui.js", "js/vendor/qrcode-generator-2.0.4.js", "js/custom-order-page.js",
  "js/custom-order-message.js"
];
const assetFiles = [
  "assets/reference/about-showcase-original.jpg", "assets/reference/auth-brand-hero.jpg",
  "assets/reference/cat-1.jpg", "assets/reference/cat-2.jpg", "assets/reference/cat-3.jpg",
  "assets/reference/cat-4.jpg", "assets/reference/cat-5.jpg", "assets/reference/cat-6.jpg",
  "assets/reference/hero-scene.jpg", "assets/reference/promo-offer-gift.jpg",
  "assets/reference/home-hero-20261024.jpg", "public/images/hero-warm-gift-desktop.jpg",
  "public/images/custom-order-light.webp", "public/images/custom-order-dark.webp",
  "public/images/custom-order-background-light.webp", "public/images/custom-order-background-dark.webp"
];
const mobileFiles = [
  "css/mobile-hero-reference.css",
  "public/images/hero-warm-gift-mobile.webp"
];
const licenseFile = "js/vendor/QRCODE-GENERATOR-LICENSE.txt";
const baseAllowed = new Set([...rootFiles, ...cssFiles, ...jsFiles, ...assetFiles, licenseFile]);
const allowed = new Set([...baseAllowed, ...mobileFiles]);
if (baseAllowed.size !== 90 || mobileFiles.length !== 2 || allowed.size !== 92) {
  throw new Error("Unexpected static manifest size.");
}

function assertInside(base, target) {
  const rel = path.relative(base, target);
  if (path.isAbsolute(rel) || rel === ".." || rel.startsWith(".." + path.sep)) {
    throw new Error("Output path escaped its allowed directory.");
  }
}
function resolveReference(fromFile, reference) {
  const value = reference.split(/[?#]/)[0].trim();
  if (!value || value.startsWith("#") || /^(?:https?:|data:|blob:|mailto:|tel:|javascript:|\/\/)/i.test(value)) return null;
  const clean = value.startsWith("/") ? value.slice(1) : path.posix.join(path.posix.dirname(fromFile), value);
  const parts = [];
  for (const part of clean.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}
async function addFile(relative) {
  if (!allowed.has(relative)) throw new Error("Blocked path in static manifest: " + relative);
  const source = path.resolve(root, relative);
  const target = path.resolve(dist, relative);
  assertInside(root, source);
  assertInside(dist, target);
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Expected regular file: " + relative);
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target);
}

for (const file of allowed) await addFile(file);
const outputFiles = [];
async function collect(directory, prefix = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new Error("Symlink found in dist: " + relative);
    if (entry.isDirectory()) await collect(path.join(directory, entry.name), relative);
    else if (entry.isFile()) outputFiles.push(relative);
  }
}
await collect(dist);
outputFiles.sort();
const notAllowlisted = outputFiles.filter(file => !allowed.has(file));
if (notAllowlisted.length || outputFiles.length !== allowed.size) {
  throw new Error("Static output audit failed: non-allowlisted=" + notAllowlisted.length + ", output=" + outputFiles.length);
}
for (const required of [
  "index.html", "css/hero-presentation.css", "css/mobile-hero-reference.css",
  "public/images/hero-warm-gift-desktop.jpg", "public/images/hero-warm-gift-mobile.webp",
  "assets/reference/home-hero-20261024.jpg", "css/custom-order-page.css",
  "js/custom-order-page.js", "js/custom-order-message.js", "public/images/custom-order-light.webp", "public/images/custom-order-dark.webp",
  "public/images/custom-order-background-light.webp", "public/images/custom-order-background-dark.webp"
]) {
  if (!allowed.has(required)) throw new Error("Required public file missing from allowlist: " + required);
}

const html = await readFile(path.join(dist, "index.html"), "utf8");
if (!html.includes("Created by Ba\u011f\u0131rov") || !html.includes("https://www.instagram.com/baghir0v.n/")) {
  throw new Error("Footer credit or Instagram link is missing.");
}
if (!html.includes("10 ildən artıqdır xidmətinizdəyik.") ||
    !html.includes("public/images/hero-warm-gift-desktop.jpg") ||
    !html.includes("public/images/hero-warm-gift-mobile.webp")) {
  throw new Error("Production design content or responsive hero assets are missing.");
}
if (!html.includes('id="customOrderPage"') || !html.includes('id="heroSecondaryCta">Özəl sifariş ver</a>') ||
    !html.includes('Hədiyyə qutusu') || !html.includes('Sifarişinizin təsviri') ||
    !html.includes('Sifariş sorğusu göndər') || !html.includes('Çevik istehsal')) {
  throw new Error("Custom-order route or required form content is missing.");
}
if (/hero-mug-steam\.webm|hero-steam-stage/i.test(html) ||
    allowed.has("public/images/hero-mug-steam.webm")) {
  throw new Error("Excluded desktop steam experiment entered the build.");
}
if (!html.includes('media="(min-width: 901px)"') ||
    !html.includes('media="(max-width: 900px)"')) {
  throw new Error("Desktop/mobile stylesheet and hero boundaries are missing.");
}

for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
  const resolved = resolveReference("index.html", match[1]);
  if (!resolved) continue;
  const target = path.resolve(dist, resolved);
  assertInside(dist, target);
  await lstat(target).catch(() => { throw new Error("Broken HTML asset reference: " + resolved); });
}
for (const match of html.matchAll(/srcset=["']([^"']+)["']/g)) {
  for (const candidate of match[1].split(",")) {
    const resolved = resolveReference("index.html", candidate.trim().split(/\s+/)[0]);
    if (!resolved) continue;
    const target = path.resolve(dist, resolved);
    assertInside(dist, target);
    await lstat(target).catch(() => { throw new Error("Broken HTML srcset reference: " + resolved); });
  }
}
for (const file of outputFiles.filter(file => /\.(?:css|js)$/i.test(file))) {
  const source = await readFile(path.join(dist, file), "utf8");
  const expression = file.endsWith(".css")
    ? /url\(\s*["']?([^"')]+)["']?\s*\)/gi
    : /(?:from\s*|import\s*\(\s*)["']([^"']+)["']/g;
  for (const match of source.matchAll(expression)) {
    const reference = match[1].trim();
    if (file.endsWith(".js") && !reference.startsWith(".")) continue;
    const resolved = resolveReference(file, reference);
    if (!resolved) continue;
    const target = path.resolve(dist, resolved);
    assertInside(dist, target);
    await lstat(target).catch(() => { throw new Error("Broken local dependency in " + file + ": " + resolved); });
  }
}

const textFiles = outputFiles.filter(file => /\.(?:html|js|css|svg|txt)$/i.test(file));
const secretPatterns = [
  ["private key", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i],
  ["service-role secret", /(?:SUPABASE_SERVICE_ROLE_KEY|service_role|service-role)\s*[:=]\s*["']\s*(?:eyJ|sb_secret_|[A-Za-z0-9_-]{24,})/i],
  ["provider secret", /(?:VERCEL_TOKEN|VERCEL_AUTOMATION_BYPASS_SECRET|TURNSTILE_SECRET_KEY|CLOUDFLARE_API_TOKEN|AWS_SECRET_ACCESS_KEY)\s*[:=]\s*["'][^"']{8,}["']/i]
];
const findings = [];
for (const file of textFiles) {
  const source = await readFile(path.join(dist, file), "utf8");
  for (const [label, pattern] of secretPatterns) {
    if (pattern.test(source)) findings.push({ file, label });
  }
}
if (findings.length) throw new Error("Secret-pattern scan failed: " + findings.map(x => x.file + " (" + x.label + ")").join(", "));

console.log("Static output audit: PASS");
console.log("Secret-pattern scan: PASS (" + textFiles.length + " text files scanned)");
console.log("Baseline allowlist plus custom-order files: PASS (90 files); mobile additions: 2; total: " + outputFiles.length);
console.log("Public files (" + outputFiles.length + "):");
for (const file of outputFiles) console.log("  " + file);

// Build-time QA on the existing credentialed, isolated Preview only.
// No secrets or provider responses are printed; no order is created.
if (process.env.VERCEL_ENV === "preview" && ["security/preview-order-spam-gateway-20261120", "preview/handover-checkout-20261203"].includes(process.env.VERCEL_GIT_COMMIT_REF)) {
  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const captcha = process.env.TURNSTILE_SECRET_KEY;
  if (url !== "https://dlwjkcqoclvlsyjmrjec.supabase.co" || !key || !captcha) {
    throw new Error("Isolated checkout QA: missing or incorrect Preview configuration");
  }
  let dbOk = false;
  let captchaOk = false;
  try {
    const headers = { apikey: key };
    if (!key.startsWith("sb_secret_")) headers.Authorization = "Bearer " + key;
    const db = await fetch(url + "/rest/v1/products?select=id&limit=1", {headers, signal: AbortSignal.timeout(8000)});
    dbOk = db.ok && Array.isArray(await db.json());
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method:"POST", body: new URLSearchParams({secret:captcha,response:"invalid-preview-qa-token"}),
      signal:AbortSignal.timeout(8000)
    });
    const result = await response.json();
    captchaOk = response.ok && result.success === false && (result["error-codes"] || []).includes("invalid-input-response") && !(result["error-codes"] || []).includes("invalid-input-secret");
  } catch { throw new Error("Isolated checkout QA: provider connection failed"); }
  if (!dbOk || !captchaOk) throw new Error("Isolated checkout QA: provider verification failed");
  console.log("Isolated checkout QA: database read and invalid CAPTCHA rejection PASS");
}
