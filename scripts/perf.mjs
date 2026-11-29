// Smoke + performance test in a real browser (Edge/Chrome via playwright-core).
// Usage: npm run build && npm run perf [-- --no-throttle] [--url http://...]
// Emulates a mid/low-end phone: 393×851 @2.75x, 4× CPU slowdown, "slow 4G" network.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';

const args = process.argv.slice(2);
const throttle = !args.includes('--no-throttle');
const urlArg = args.includes('--url') ? args[args.indexOf('--url') + 1] : null;
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(existsSync);
if (!EDGE) { console.error('No Edge/Chrome found'); process.exit(1); }
mkdirSync('reports/screenshots', { recursive: true });

let server;
let url = urlArg;
if (!url) {
  const dir = args.includes('--dir') ? args[args.indexOf('--dir') + 1] : null;
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', '4317', '--strictPort', ...(dir ? ['--outDir', '../' + dir] : [])], { stdio: 'pipe' });
  await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('4317')) res(); }));
  url = 'http://localhost:4317/';
}

const gpu = args.includes('--gpu');
const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: gpu ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 393, height: 851 }, deviceScaleFactor: 2.75, isMobile: true, hasTouch: true, locale: 'bn-BD' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
const cdp = await ctx.newCDPSession(page);
await cdp.send('Network.enable');
let bytes = 0; const byType = {};
const reqType = new Map();
cdp.on('Network.responseReceived', (e) => reqType.set(e.requestId, { url: e.response.url, type: e.type }));
cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; const t = reqType.get(e.requestId); const k = t ? (t.url.includes('/data/') ? 'data:' + t.url.split('/data/')[1].split('/')[0] : t.type) : '?'; byType[k] = (byType[k] ?? 0) + e.encodedDataLength; });
if (throttle) {
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
}
const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded' });
try { await page.waitForSelector('#boot', { state: 'hidden', timeout: 120000 }); }
catch (e) { console.log('BOOT FAILED:', await page.textContent('#boot-msg'), errors.join(' || ')); await page.screenshot({ path: 'reports/screenshots/boot-fail.png' }); await browser.close(); server?.kill(); process.exit(1); }
const tBoot = Date.now() - t0;
const shellBytes = bytes;
await page.waitForTimeout(2500);
await page.screenshot({ path: 'reports/screenshots/1-choose-para.png' });
// Onboarding: start at the pilot ward.
await page.locator('#sheet button.btn').last().click();
await page.waitForSelector('.offer', { timeout: 60000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: 'reports/screenshots/2-offers.png' });
const tOffers = Date.now() - t0;
await page.locator('.offer').first().click();
await page.waitForFunction(() => window.__goli?.phase() === 'riding' || window.__goli?.phase() === 'jam', null, { timeout: 60000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: 'reports/screenshots/3-riding.png' });
// FPS while riding (camera follows the rider → the map re-renders every frame).
const fps = await page.evaluate(() => new Promise((res) => {
  let n = 0; const t = performance.now(); const times = [];
  let prev = t;
  const f = (now) => { n++; times.push(now - prev); prev = now; if (now - t < 8000) requestAnimationFrame(f); else { times.sort((a, b) => a - b); res({ avg: n / ((now - t) / 1000), p95FrameMs: times[Math.floor(times.length * 0.95)] }); } };
  requestAnimationFrame(f);
}));
await page.screenshot({ path: 'reports/screenshots/4-riding-later.png' });
const state = await page.evaluate(() => ({ phase: window.__goli.phase(), router: window.__goli.routerMode(), tiles: window.__goli.tileStats }));
// Language toggle → English, screenshot.
await page.click('#btn-lang');
await page.waitForTimeout(800);
await page.screenshot({ path: 'reports/screenshots/5-english.png' });
const renderer = await page.evaluate(() => { const c = document.createElement('canvas').getContext('webgl2'); const d = c?.getExtension('WEBGL_debug_renderer_info'); return d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
const report = { url, throttle, gpu, renderer, bootMs: tBoot, offersMs: tOffers, shellTransferKB: Math.round(shellBytes / 1024), totalTransferKB: Math.round(bytes / 1024), byTypeKB: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, Math.round(v / 1024)])), fps, state, errors: errors.slice(0, 20) };
console.log(JSON.stringify(report, null, 2));
await browser.close();
server?.kill();
