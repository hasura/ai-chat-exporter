// The panel on the demo page (invented data, no network): the new rows and the Download feedback.
//   node build.mjs && node test/panel.test.mjs        needs Chrome or Chromium (set CHROME to its path)
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const demo = join(here, '..', 'store', 'demo');
const bundle = await build({ entryPoints: [join(demo, 'demo.js')], bundle: true, format: 'iife', target: 'chrome111', write: false, loader: { '.css': 'text' }, logLevel: 'warning' });
const files = { '/': [await readFile(join(demo, 'demo.html')), 'text/html'], '/demo.js': [Buffer.from(bundle.outputFiles[0].contents), 'text/javascript'] };
const server = createServer((req, res) => {
  const hit = files[new URL(req.url, 'http://x').pathname];
  if (!hit) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': hit[1] }).end(hit[0]);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const profile = await mkdtemp(join(tmpdir(), 'exporter-panel-test-'));
const port = 9700 + Math.floor(Math.random() * 200);
const chrome = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });

try {
  for (let i = 0; ; i++) {
    try { await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; } catch { if (i > 100) throw new Error('Chrome did not start'); await new Promise((r) => setTimeout(r, 100)); }
  }
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); } };
  const send = (method, params = {}) => new Promise((resolve) => { pending.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => {
    const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description || 'page error');
    return m.result?.result?.value;
  };
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?scene=select&mode=light` });
  for (let i = 0; !(await run('window.__demoReady === true').catch(() => false)); i++) {
    if (i > 300) throw new Error(`the demo page did not get ready: ${await run('window.__demoError || ""').catch(() => '')}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const panel = 'document.querySelector("[id$=\\"-panel\\"]").shadowRoot';
  const labels = await run(`[...${panel}.querySelectorAll('.t')].map((x) => x.textContent)`);
  for (const l of ['Claude Code sessions', 'Projects with threads', 'Settings and account']) assert.ok(labels.includes(l), `row "${l}"`);
  assert.match(await run(`${panel}.querySelector('.sum').textContent`), /project threads/);

  // Closing the save window is said, not silent.
  await run(`window.showSaveFilePicker = () => Promise.reject(new DOMException('closed', 'AbortError'));
    [...${panel}.querySelectorAll('button')].find((b) => b.textContent === 'Download').click();
    new Promise((r) => setTimeout(r, 300))`);
  assert.match(await run(`${panel}.querySelector('.note').textContent`), /save window was closed/);
  ws.close();
  console.log('panel: new rows shown, closing the save window is reported');
} finally {
  chrome.kill();
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
