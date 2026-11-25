// Makes the store screenshots from the demo page (invented data, no network).
//   node build.mjs && node store/demo/shoot.mjs            writes store/screenshots/*.png
//   node store/demo/shoot.mjs --serve                      only serves the demo page, to look at it
// Needs Chrome or Chromium. Set CHROME to its path if it is not found as "google-chrome".
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const outDir = join(root, 'store', 'screenshots');

const SHOTS = [
  { file: '01-scan-then-choose.png', scene: 'select', mode: 'light', width: 1280, height: 800 },
  { file: '02-pick-chats.png', scene: 'picker', mode: 'light', width: 1280, height: 800 },
  { file: '03-exporting.png', scene: 'export', mode: 'dark', width: 1280, height: 800 },
  { file: '04-finished.png', scene: 'done', mode: 'light', width: 1280, height: 800 },
  { file: 'promo-tile-440x280.png', scene: 'tile', mode: 'light', width: 440, height: 280 },
];

const bundle = await build({
  entryPoints: [join(here, 'demo.js')], bundle: true, format: 'iife', target: 'chrome111', write: false,
  loader: { '.css': 'text' }, legalComments: 'none', logLevel: 'warning',
});
const files = {
  '/': [await readFile(join(here, 'demo.html')), 'text/html; charset=utf-8'],
  '/demo.js': [Buffer.from(bundle.outputFiles[0].contents), 'text/javascript; charset=utf-8'],
  '/icon.png': [await readFile(join(root, 'dist', 'icons', '128.png')), 'image/png'],
};
const server = createServer((req, res) => {
  const hit = files[new URL(req.url, 'http://x').pathname];
  if (!hit) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'content-type': hit[1], 'cache-control': 'no-store' }).end(hit[0]);
});
const wantPort = Number(process.env.PORT || 0);
await new Promise((r) => server.listen(wantPort, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

if (process.argv.includes('--serve')) {
  console.log(`demo page: ${base}/?scene=select&mode=light   (scenes: select, picker, export, done, tile)`);
} else {
  const profile = await mkdtemp(join(tmpdir(), 'exporter-shots-'));
  const debugPort = 9300 + Math.floor(Math.random() * 400);
  const chrome = spawn(process.env.CHROME || 'google-chrome', [
    '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--force-device-scale-factor=1', 'about:blank',
  ], { stdio: 'ignore' });
  let failed = false;
  try {
    const cdp = `http://127.0.0.1:${debugPort}`;
    for (let i = 0; ; i++) {
      try { await (await fetch(`${cdp}/json/version`)).json(); break; } catch (e) { if (i > 100) throw new Error('Chrome did not start'); await new Promise((r) => setTimeout(r, 100)); }
    }
    await mkdir(outDir, { recursive: true });
    for (const shot of SHOTS) {
      const target = await (await fetch(`${cdp}/json/new?about:blank`, { method: 'PUT' })).json();
      const ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      let id = 0;
      const pending = new Map();
      ws.onmessage = (ev) => { const m = JSON.parse(ev.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
      const send = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
      const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
      await send('Emulation.setDeviceMetricsOverride', { width: shot.width, height: shot.height, deviceScaleFactor: 1, mobile: false });
      await send('Page.navigate', { url: `${base}/?scene=${shot.scene}&mode=${shot.mode}` });
      const end = Date.now() + 300000;
      for (;;) {
        const err = await evaluate('window.__demoError || ""');
        if (err) throw new Error(`${shot.scene}: ${err}`);
        if (await evaluate('window.__demoReady === true')) break;
        if (Date.now() > end) throw new Error(`${shot.scene}: the demo page did not get ready`);
        await new Promise((r) => setTimeout(r, 200));
      }
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(outDir, shot.file), Buffer.from(data, 'base64'));
      console.log(`wrote store/screenshots/${shot.file}`);
      ws.close();
      await fetch(`${cdp}/json/close/${target.id}`).catch(() => {});
    }
  } catch (e) {
    failed = true;
    console.error(String(e?.message || e));
  } finally {
    chrome.kill();
    await new Promise((r) => setTimeout(r, 300));
    await rm(profile, { recursive: true, force: true }).catch(() => {});
    server.close();
  }
  process.exit(failed ? 1 : 0);
}
