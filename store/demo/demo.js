// The demo page: the real panel, run against invented data (see data.js). Used for the store
// screenshots, so they never show anyone's account. The scene comes from the address:
//   ?scene=select|picker|export|done|tile   &mode=light|dark
import { createPanel } from '../../src/panel.js';
import { NAME, SLUG } from '../../src/brand.js';
import { installDemo } from './data.js';

const params = new URLSearchParams(location.search);
const scene = params.get('scene') || 'select';
const mode = params.get('mode') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.mode = mode;

const CAPTIONS = {
  select: ['Scan first, then choose', 'See what your Claude account holds before you download anything: chats, projects, files, artifacts, Claude Code sessions, memory and more.'],
  picker: ['Pick exactly the chats you want', 'Open any row to tick chats one by one. Search by title or narrow to recent ones.'],
  export: ['One zip, saved on your computer', 'The extension reads from claude.ai in your own signed-in tab and writes to the file you choose. Nothing is sent anywhere else.'],
  done: ['Chats you can read, files you can open', 'Every chat as Markdown and as the full JSON, next to its files and every version of its artifacts.'],
};
const CHIPS = ['Read-only', 'No sign-up, no tracking', 'Works on personal and team workspaces'];
const TREE = `claude-export-${new Date().toISOString().slice(0, 10)}.zip
\u251c\u2500 index.md
\u251c\u2500 manifest.json
\u251c\u2500 Juniper Studio/
\u2502  \u251c\u2500 chats/
\u2502  \u2502  \u2514\u2500 2026-11-18 Homepage copy, second draft [3f9a1c2e]/
\u2502  \u2502     \u251c\u2500 conversation.md
\u2502  \u2502     \u251c\u2500 conversation.json
\u2502  \u2502     \u251c\u2500 files/
\u2502  \u2502     \u2514\u2500 artifacts/
\u2502  \u251c\u2500 projects/
\u2502  \u251c\u2500 claude-code-sessions/
\u2502  \u251c\u2500 memory/
\u2502  \u2514\u2500 skills/
\u2514\u2500 Personal/`;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function brand() {
  const b = el('div', 'brand');
  const img = el('img');
  img.src = '/icon.png';
  img.alt = '';
  b.append(img, el('span', null, NAME));
  return b;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(test, what, ms = 90000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = test();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

async function run() {
  const stage = document.getElementById('stage');
  if (scene === 'tile') {
    document.body.classList.add('tile');
    stage.append(brand(), el('p', 'tileline', 'Your Claude chats, files and projects in one zip'));
    return;
  }
  const [headline, sub] = CAPTIONS[scene] || CAPTIONS.select;
  stage.append(brand(), el('h1', null, headline), el('p', 'sub', sub));
  if (scene === 'done') stage.append(el('pre', 'tree', TREE));
  else {
    const chips = el('div', 'chips');
    for (const c of CHIPS) chips.append(el('span', 'chip', c));
    stage.append(chips);
  }
  stage.append(el('p', 'fine', 'Sample data. An independent project, not affiliated with Anthropic.'));

  // The finished scene runs at about the pace of a real export, so the time it shows is believable.
  const state = installDemo(scene === 'export' ? { latency: 90, holdAfterChats: 52 } : scene === 'done' ? { latency: 420 } : {});
  const panel = createPanel({ version: 'demo' });
  const root = document.getElementById(`${SLUG}-panel`).shadowRoot;
  const all = (sel) => [...root.querySelectorAll(sel)];

  await until(() => panel.phase === 'select', 'the scan');
  await until(() => !all('.meta').some((m) => m.textContent.includes('checking')), 'file sizes');
  await sleep(400);
  if (scene === 'picker') {
    const row = all('.row').find((r) => r.querySelector(':scope > .line .t')?.textContent === 'Chats');
    row.querySelector(':scope > .line .tw').click();
    await until(() => row.querySelectorAll('.rows .chk input').length > 5, 'the chat list');
    const boxes = [...row.querySelectorAll('.rows .chk input')];
    for (const i of [1, 4, 5]) boxes[i].click();
  }
  if (scene === 'export' || scene === 'done') {
    root.querySelector('.btn.primary').click();
    if (scene === 'export') { await until(() => state.held, 'the export to reach the hold point'); await sleep(1500); }
    else await until(() => panel.phase === 'done', 'the export', 240000);
  }
  await sleep(300);
}

run().then(() => { window.__demoReady = true; }, (e) => { window.__demoError = String(e?.stack || e); });
