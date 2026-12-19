// The panel: scan the account, let the user tick what to download, then export it.
import { readRequestLog } from './recorder.js';
import { Client } from './api.js';
import { scanAccount, sizeChats } from './scan.js';
import { defaultSelection, summarize, summaryText } from './selection.js';
import { Exporter } from './export.js';
import { ZipWriter, BlobSink, StreamSink } from './zip.js';
import { fmtBytes, fmtNum, plural, errText } from './util.js';
import CSS from './panel.css';
import { NAME, SLUG } from './brand.js';

const HOST_ID = `${SLUG}-panel`;
const TMP_PREFIX = `${SLUG}-tmp-`;
const PAGE = 200;

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const tri = (n, total) => (n === 0 ? false : n === total ? true : 'mixed');
const isAbort = (e) => e?.name === 'AbortError';
const day = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
const duration = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

function saveAs(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
}

// Where the zip goes. First choice: a file the user picks, written as the export runs.
// Without that API: a temporary file in the browser's private storage, handed to the downloads
// folder at the end. Last resort: in memory.
async function openTarget(name) {
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Zip archive', accept: { 'application/zip': ['.zip'] } }] });
      const writable = await handle.createWritable();
      return {
        kind: 'file', label: handle.name, sink: new StreamSink(writable),
        deliver: async () => {},
        discard: async () => { try { await handle.remove?.(); } catch { /* an empty file may be left behind */ } },
      };
    } catch (e) {
      if (isAbort(e)) return null; // the save dialog was closed
    }
  }
  try {
    const root = await navigator.storage.getDirectory();
    const tmp = `${TMP_PREFIX}${Date.now()}.zip`;
    const fh = await root.getFileHandle(tmp, { create: true });
    const writable = await fh.createWritable();
    const remove = () => root.removeEntry(tmp).catch(() => {});
    return { kind: 'temp', label: name, sink: new StreamSink(writable), deliver: async () => saveAs(await fh.getFile(), name), discard: remove, cleanup: remove };
  } catch { /* private storage is unavailable */ }
  return { kind: 'memory', label: name, sink: new BlobSink(), deliver: async (blob) => saveAs(blob, name), discard: async () => {} };
}

async function removeStaleTemp() {
  try {
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) if (name.startsWith(TMP_PREFIX)) await root.removeEntry(name).catch(() => {});
  } catch { /* nothing to clean */ }
}

export function createPanel({ version = 'dev' } = {}) {
  document.getElementById(HOST_ID)?.remove();
  const host = document.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  shadow.adoptedStyleSheets = [sheet];

  const acct = h('div', { class: 'acct u' });
  const rescanBtn = h('button', { class: 'icon', title: 'Scan again', 'aria-label': 'Scan again', text: '\u21bb', onclick: () => startScan() });
  const head = h('div', { class: 'head' },
    h('div', { class: 'ttl' }, h('h1', { text: NAME }), acct),
    rescanBtn,
    h('button', { class: 'icon', title: 'Hide', 'aria-label': 'Hide', text: '\u2715', onclick: () => setOpen(false) }));
  const body = h('div', { class: 'body' });
  const foot = h('div', { class: 'foot', hidden: true });
  const panel = h('section', { class: 'panel', role: 'dialog', 'aria-label': NAME }, head, body, foot);
  const pill = h('button', { class: 'pill', hidden: true, onclick: () => setOpen(true) });
  const wrap = h('div', { class: 'wrap' }, panel, pill);
  shadow.append(wrap);
  document.documentElement.append(host);

  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const applyTheme = () => {
    const mode = document.documentElement.dataset.mode;
    wrap.dataset.mode = mode === 'dark' || (mode !== 'light' && darkQuery.matches) ? 'dark' : 'light';
  };
  applyTheme();
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
  darkQuery.addEventListener('change', applyTheme);

  let open = true;
  let scan = null;
  let sel = null;
  let scanAc = null;
  let sizeAc = null;
  let exportAc = null;
  let exporting = false;
  let phase = 'scan';
  let saveMsg = '';
  let refreshTimer = null;
  const updaters = new Set();

  function setOpen(v) {
    open = v;
    panel.hidden = !v;
    pill.hidden = v || !exporting;
  }
  // keep: the caller has just registered this view's updaters while building its nodes.
  function setView(nodes, footNodes, keep = false) {
    if (!keep) updaters.clear();
    body.replaceChildren(...[nodes].flat(Infinity));
    body.scrollTop = 0;
    foot.replaceChildren(...[footNodes || []].flat(Infinity));
    foot.hidden = !footNodes;
  }
  function refresh() { for (const f of [...updaters]) f(); }
  function refreshSoon() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => { refreshTimer = null; refresh(); }, 200);
  }

  // ---- scan -------------------------------------------------------------------------------

  async function startScan() {
    if (exporting) return;
    scanAc?.abort();
    sizeAc?.abort();
    const ac = new AbortController();
    scanAc = ac;
    phase = 'scan';
    rescanBtn.disabled = true;
    const status = h('p', { text: 'Looking at what your account holds.' });
    setView(h('div', { class: 'center' }, h('div', { class: 'spin' }), h('h2', { text: 'Scanning your Claude account' }), status,
      h('p', { text: 'Read-only: nothing in your account is changed.' })));
    let read = 0;
    try {
      const client = new Client({ signal: ac.signal });
      const result = await scanAccount(client, () => { read++; status.textContent = `Looking at what your account holds. ${read} lists read.`; });
      if (ac.signal.aborted) return;
      scan = result;
      sel = defaultSelection(scan);
      acct.textContent = scan.account.email || scan.account.name || '';
      rescanBtn.disabled = false;
      if (!scan.orgs.length) {
        setView(h('div', { class: 'center' }, h('h2', { text: 'Nothing to export' }), h('p', { text: 'This account has no workspace with chats.' })));
        return;
      }
      showSelect();
      startSizing();
    } catch (e) {
      if (isAbort(e) || ac.signal.aborted) return;
      rescanBtn.disabled = false;
      setView(h('div', { class: 'center' }, h('h2', { text: 'The scan did not finish' }), h('p', { class: 'bad', text: errText(e) }),
        h('button', { class: 'btn', text: 'Scan again', onclick: () => startScan() })));
    }
  }

  async function startSizing() {
    sizeAc?.abort();
    const ac = new AbortController();
    sizeAc = ac;
    const client = new Client({ signal: ac.signal });
    for (const org of scan.orgs) {
      if (ac.signal.aborted) return;
      try { await sizeChats(client, org, refreshSoon); } catch (e) { if (!isAbort(e)) org.sizing.state = 'failed'; }
    }
    refreshSoon();
  }

  // ---- selection --------------------------------------------------------------------------

  function checkRow({ label, user = false, hint, userHint = false, meta, get, set, body: makeBody, enabled, startOpen = false }) {
    const box = h('input', { type: 'checkbox' });
    box.addEventListener('change', () => { set(box.checked); refresh(); });
    const metaEl = h('span', { class: 'meta' });
    const lab = h('label', { class: 'chk' }, box,
      h('span', { class: 'lbl' }, h('span', { class: user ? 't u' : 't', text: label, title: user ? label : null }), hint ? h('span', { class: userHint ? 'hint u' : 'hint', text: hint }) : null),
      metaEl);
    let expanded = false;
    let bodyEl = null;
    const toggle = makeBody
      ? h('button', { class: 'tw', 'aria-expanded': 'false', 'aria-label': `Show what is in ${user ? 'this item' : label}`, onclick: () => setExpanded(!expanded) })
      : h('span', { class: 'tw ph' });
    const el = h('div', { class: 'row' }, h('div', { class: 'line' }, toggle, lab));
    function setExpanded(v) {
      expanded = v;
      toggle.setAttribute('aria-expanded', String(v));
      if (v && !bodyEl) { bodyEl = h('div', { class: 'sub' }, makeBody()); el.append(bodyEl); refresh(); }
      if (bodyEl) bodyEl.hidden = !v;
    }
    updaters.add(() => {
      const v = get();
      box.checked = v === true;
      box.indeterminate = v === 'mixed';
      if (enabled) box.disabled = !enabled();
      metaEl.textContent = typeof meta === 'function' ? meta() : meta || '';
    });
    if (startOpen && makeBody) setExpanded(true);
    return el;
  }

  // A searchable list of chats with a tick each.
  function chatList(s, chats) {
    let query = '';
    let since = 0;
    let shown = PAGE;
    let mine = [];
    const rowsEl = h('div', { class: 'rows' });
    const info = h('span');
    const matching = () => chats.filter((c) => (!query || (c.name || 'untitled chat').toLowerCase().includes(query)) && (!since || new Date(c.updated_at).getTime() >= since));
    const tickBtn = h('button', { class: 'link', onclick: () => { for (const c of matching()) s.chats.add(c.uuid); refresh(); } });
    const untickBtn = h('button', { class: 'link', onclick: () => { for (const c of matching()) s.chats.delete(c.uuid); refresh(); } });
    function build() {
      for (const f of mine) updaters.delete(f);
      mine = [];
      const m = matching();
      const filtered = !!query || !!since;
      const out = [];
      for (const c of m.slice(0, shown)) {
        const box = h('input', { type: 'checkbox' });
        box.addEventListener('change', () => { if (box.checked) s.chats.add(c.uuid); else s.chats.delete(c.uuid); refresh(); });
        const metaEl = h('span', { class: 'meta' });
        const name = c.name || 'Untitled chat';
        out.push(h('label', { class: 'chk' }, box, h('span', { class: 'lbl' }, h('span', { class: 't u', text: `${c.is_starred ? '\u2605 ' : ''}${name}`, title: name })), metaEl));
        const update = () => {
          box.checked = s.chats.has(c.uuid);
          metaEl.textContent = `${c.fileBytes ? `${fmtBytes(c.fileBytes)} \u00b7 ` : ''}${day(c.updated_at || c.created_at)}`;
        };
        update();
        mine.push(update);
        updaters.add(update);
      }
      if (!m.length) out.push(h('div', { class: 'empty', text: 'No chats match.' }));
      if (m.length > shown) out.push(h('button', { class: 'link more', text: `Show ${fmtNum(Math.min(500, m.length - shown))} more`, onclick: () => { shown += 500; build(); } }));
      rowsEl.replaceChildren(...out);
      info.textContent = filtered ? `${fmtNum(m.length)} of ${fmtNum(chats.length)} match` : '';
      tickBtn.textContent = filtered ? `Tick these ${fmtNum(m.length)}` : 'Tick all';
      untickBtn.textContent = filtered ? `Untick these ${fmtNum(m.length)}` : 'Untick all';
    }
    const search = h('input', { type: 'search', placeholder: 'Search chat titles', 'aria-label': 'Search chat titles' });
    search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); shown = PAGE; build(); });
    const range = h('select', { 'aria-label': 'Last updated' },
      [['0', 'Any time'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']].map(([v, t]) => h('option', { value: v, text: t })));
    range.addEventListener('change', () => { const n = Number(range.value); since = n ? Date.now() - n * 864e5 : 0; shown = PAGE; build(); });
    build();
    return h('div', { class: 'list' },
      chats.length > 8 ? h('div', { class: 'tools' }, search, range) : null,
      h('div', { class: 'tools2' }, tickBtn, untickBtn, h('span', { class: 'sp' }), info),
      rowsEl);
  }

  function orgSection(org, startOpen) {
    const s = sel.orgs[org.uuid];
    const byProject = new Map();
    const loose = [];
    for (const c of org.chats) {
      if (!c.project_uuid) { loose.push(c); continue; }
      if (!byProject.has(c.project_uuid)) byProject.set(c.project_uuid, []);
      byProject.get(c.project_uuid).push(c);
    }
    const chatsOf = (p) => byProject.get(p.uuid) || [];
    const setChats = (list, v) => { for (const c of list) { if (v) s.chats.add(c.uuid); else s.chats.delete(c.uuid); } };
    const ticked = (list) => { let n = 0; for (const c of list) if (s.chats.has(c.uuid)) n++; return n; };
    const setProject = (p, v) => { setChats(chatsOf(p), v); if (v) s.projectKnowledge.add(p.uuid); else s.projectKnowledge.delete(p.uuid); };
    const projectState = (p) => tri(ticked(chatsOf(p)) + (s.projectKnowledge.has(p.uuid) ? 1 : 0), chatsOf(p).length + 1);
    const projectMeta = (p) => [p.chatCount ? plural(p.chatCount, 'chat') : '', p.docs_count ? plural(p.docs_count, 'doc') : '', p.files_count ? plural(p.files_count, 'file') : ''].filter(Boolean).join(' \u00b7 ');
    const knowledgeRow = (p) => checkRow({
      label: 'Instructions and knowledge', meta: [p.docs_count ? plural(p.docs_count, 'doc') : '', p.files_count ? plural(p.files_count, 'file') : ''].filter(Boolean).join(' \u00b7 '),
      get: () => s.projectKnowledge.has(p.uuid), set: (v) => { if (v) s.projectKnowledge.add(p.uuid); else s.projectKnowledge.delete(p.uuid); },
    });
    const projectRow = (p, showOwner) => checkRow({
      label: p.name, user: true, userHint: true,
      hint: [showOwner && p.creatorName ? `by ${p.creatorName}` : '', p.archived ? 'archived' : ''].filter(Boolean).join(' \u00b7 '),
      meta: () => projectMeta(p), get: () => projectState(p), set: (v) => setProject(p, v),
      body: chatsOf(p).length ? () => [knowledgeRow(p), chatList(s, chatsOf(p))] : null,
    });
    const totals = () => {
      let files = 0; let bytes = 0; let unsized = 0; let arts = 0; let chats = 0;
      for (const c of org.chats) {
        if (!s.chats.has(c.uuid)) continue;
        chats++;
        if (c.fileBytes == null) unsized++; else { files += c.fileCount; bytes += c.fileBytes; }
        if (org.artifactChats.has(c.uuid)) arts++;
      }
      return { files, bytes, unsized, arts, chats };
    };

    const kids = [];
    for (const w of org.warnings) kids.push(h('div', { class: 'warn', text: w }));

    if (loose.length) {
      kids.push(checkRow({
        label: 'Chats', hint: org.projects.length ? 'Chats that are not in a project' : '',
        meta: () => `${fmtNum(ticked(loose))} of ${fmtNum(loose.length)}`,
        get: () => tri(ticked(loose), loose.length), set: (v) => setChats(loose, v), body: () => chatList(s, loose),
      }));
    }

    const own = org.projects.filter((p) => p.mine || p.chatCount > 0);
    const shared = org.projects.filter((p) => !(p.mine || p.chatCount > 0));
    if (org.projects.length) kids.push(h('div', { class: 'grp', text: 'Projects' }));
    for (const p of own) kids.push(projectRow(p, !p.mine));
    if (shared.length) {
      const n = () => shared.filter((p) => s.projectKnowledge.has(p.uuid)).length;
      kids.push(checkRow({
        label: 'Shared by teammates', hint: 'Projects other people made, where you have no chats',
        meta: () => `${fmtNum(n())} of ${fmtNum(shared.length)}`, get: () => tri(n(), shared.length),
        set: (v) => { for (const p of shared) setProject(p, v); }, body: () => shared.map((p) => projectRow(p, true)),
      }));
    }

    if (org.chats.length) {
      kids.push(h('div', { class: 'grp', text: 'With each ticked chat' }));
      kids.push(checkRow({
        label: 'Files', hint: 'Your uploads and the files Claude made',
        meta: () => {
          const t = totals();
          const sizing = org.sizing.state === 'running' && org.sizing.done < org.sizing.total;
          if (sizing) return `${t.files ? `${fmtBytes(t.bytes)}, ` : ''}checking ${fmtNum(org.sizing.done)}/${fmtNum(org.sizing.total)}`;
          return t.files ? `at least ${fmtNum(t.files)} \u00b7 ${fmtBytes(t.bytes)}` : t.unsized ? 'size unknown' : 'none';
        },
        get: () => s.chatFiles, set: (v) => { s.chatFiles = v; },
      }));
      kids.push(checkRow({
        label: 'Artifacts', hint: 'Every version of each artifact',
        meta: () => { const t = totals(); return org.artifactCount ? `in ${plural(t.arts, 'chat')}` : 'none found'; },
        get: () => s.artifacts, set: (v) => { s.artifacts = v; },
      }));
    }

    const hasMemory = org.memory.chars > 0 || org.memory.entries.length > 0;
    kids.push(h('div', { class: 'grp', text: 'Also in this workspace' }));
    const codeSessions = org.sessions.filter((x) => x.kind !== 'project');
    const KIND = { scheduled: 'scheduled task', cowork: 'Cowork' };
    if (codeSessions.length) {
      const picked = () => codeSessions.filter((x) => s.sessions.has(x.id)).length;
      kids.push(checkRow({
        label: 'Claude Code sessions', hint: 'Each session with its full event log, including scheduled task and Cowork runs',
        meta: () => `${fmtNum(picked())} of ${fmtNum(codeSessions.length)}`,
        get: () => tri(picked(), codeSessions.length),
        set: (v) => { for (const x of codeSessions) { if (v) s.sessions.add(x.id); else s.sessions.delete(x.id); } },
        body: () => codeSessions.map((x) => checkRow({
          label: x.title, user: true, meta: [KIND[x.kind], day(x.updated_at || x.created_at)].filter(Boolean).join(' \u00b7 '),
          get: () => s.sessions.has(x.id), set: (v) => { if (v) s.sessions.add(x.id); else s.sessions.delete(x.id); },
        })),
      }));
    }
    const groups = org.threadGroups || [];
    if (groups.length) {
      const ids = (g) => g.sessions.map((x) => x.id);
      const pickedIn = (g) => ids(g).filter((id) => s.sessions.has(id)).length + (g.channel && s.channels.has(g.channel.id) ? 1 : 0);
      const sizeOf = (g) => g.sessions.length + (g.channel ? 1 : 0);
      const setGroup = (g, v) => {
        for (const id of ids(g)) { if (v) s.sessions.add(id); else s.sessions.delete(id); }
        if (g.channel) { if (v) s.channels.add(g.channel.id); else s.channels.delete(g.channel.id); }
      };
      const all = () => groups.reduce((n, g) => n + sizeOf(g), 0);
      const picked = () => groups.reduce((n, g) => n + pickedIn(g), 0);
      const threadCount = groups.reduce((n, g) => n + g.threads.length, 0);
      kids.push(checkRow({
        label: 'Projects with threads', hint: 'Each project\u2019s chat and threads: your messages, Claude\u2019s replies and the full work log',
        meta: `${plural(groups.length, 'project')} \u00b7 ${plural(threadCount, 'thread')}`,
        get: () => tri(picked(), all()),
        set: (v) => { for (const g of groups) setGroup(g, v); },
        body: () => groups.map((g) => checkRow({
          label: g.name, user: true, meta: `${plural(g.threads.length, 'thread')}`,
          get: () => tri(pickedIn(g), sizeOf(g)), set: (v) => setGroup(g, v),
          body: g.sessions.length ? () => g.sessions.map((x) => checkRow({
            label: x === g.root ? 'Project chat' : x.title, user: x !== g.root, meta: day(x.updated_at || x.created_at),
            get: () => s.sessions.has(x.id), set: (v) => { if (v) s.sessions.add(x.id); else s.sessions.delete(x.id); },
          })) : undefined,
        })),
      }));
    }
    if (hasMemory) {
      kids.push(checkRow({
        label: 'Memory', hint: 'What Claude remembers about you',
        meta: org.memory.entries.length ? plural(org.memory.entries.length, 'file') : '', get: () => s.memory, set: (v) => { s.memory = v; },
      }));
    }
    if (org.skills.length) {
      const custom = org.skills.filter((k) => !k.builtin).length;
      kids.push(checkRow({
        label: 'Skills', hint: 'The list, and the file of each skill you added',
        meta: `${fmtNum(custom)} yours \u00b7 ${fmtNum(org.skills.length - custom)} built in`, get: () => s.skills, set: (v) => { s.skills = v; if (!v) s.builtinSkills = false; },
        body: () => checkRow({
          label: 'Built-in skill files too', hint: 'Anthropic\u2019s own skills, the same for everyone',
          get: () => s.builtinSkills, set: (v) => { s.builtinSkills = v; if (v) s.skills = true; },
        }),
      }));
    }
    if (org.shares.length) {
      kids.push(checkRow({ label: 'Shared links', hint: 'Links you shared, with a snapshot of each chat', meta: fmtNum(org.shares.length), get: () => s.shares, set: (v) => { s.shares = v; } }));
    }
    if (org.duet) kids.push(checkRow({ label: 'Claude Duet', hint: 'Duet home, other sessions and work settings; each project also gets its Duet tasks, files, threads and routines', meta: fmtNum(org.duetChannels?.size || 0), get: () => s.duet, set: (v) => { s.duet = v; } }));
    kids.push(checkRow({ label: 'Settings and account', hint: 'Profile, styles, connectors, plugins, scheduled tasks, environments, and your Artifacts and Docs library', get: () => s.settings, set: (v) => { s.settings = v; } }));

    const obody = h('div', { class: 'obody', hidden: !startOpen }, kids);
    const ometa = h('span', { class: 'ometa' });
    const tw = h('span', { class: 'tw', 'aria-expanded': String(startOpen) });
    const headBtn = h('button', { class: 'orghead', 'aria-expanded': String(startOpen), onclick: () => {
      obody.hidden = !obody.hidden;
      tw.setAttribute('aria-expanded', String(!obody.hidden));
      headBtn.setAttribute('aria-expanded', String(!obody.hidden));
    } }, tw, h('span', { class: 'oname u', text: org.name, title: org.name }), ometa);
    updaters.add(() => {
      const t = totals();
      ometa.textContent = [`${fmtNum(t.chats)} of ${plural(org.chats.length, 'chat')}`, org.projects.length ? plural(org.projects.length, 'project') : ''].filter(Boolean).join(' \u00b7 ');
    });
    return h('div', { class: 'org' }, headBtn, obody);
  }

  function applyPreset(kind) {
    if (kind === 'mine') { sel = defaultSelection(scan); showSelect(); return; }
    const on = kind === 'all';
    for (const org of scan.orgs) {
      const s = sel.orgs[org.uuid];
      s.chats = new Set(on ? org.chats.map((c) => c.uuid) : []);
      s.projectKnowledge = new Set(on ? org.projects.map((p) => p.uuid) : []);
      s.sessions = new Set(on ? org.sessions.map((x) => x.id) : []);
      s.channels = new Set(on ? (org.channels || []).map((c) => c.id) : []);
      for (const k of ['chatFiles', 'artifacts', 'memory', 'skills', 'builtinSkills', 'shares', 'settings', 'duet']) s[k] = on;
    }
    refresh();
  }

  function showSelect() {
    phase = 'select';
    rescanBtn.disabled = false;
    updaters.clear();
    const sum = h('div', { class: 'sum' });
    const note = h('div', { class: 'note' });
    const go = h('button', { class: 'btn primary', text: 'Download', onclick: () => startExport((msg) => { saveMsg = msg; refresh(); }) });
    const presets = h('div', { class: 'presets' }, 'Tick:',
      h('button', { class: 'link', text: 'My things', title: 'Everything of yours; teammates\u2019 projects left out', onclick: () => applyPreset('mine') }),
      h('button', { class: 'link', text: 'Everything', onclick: () => applyPreset('all') }),
      h('button', { class: 'link', text: 'Nothing', onclick: () => applyPreset('none') }));
    const busiest = scan.orgs.reduce((a, b) => (b.chats.length + b.projects.length > a.chats.length + a.projects.length ? b : a), scan.orgs[0]);
    setView([presets, scan.orgs.map((org) => orgSection(org, scan.orgs.length === 1 || org === busiest)), helpFix()],
      [sum, note, h('div', { class: 'acts' }, go)], true);
    updaters.add(() => {
      const t = summarize(scan, sel);
      sum.textContent = summaryText(t);
      const sizing = scan.orgs.some((o) => o.sizing.state === 'running');
      note.textContent = saveMsg && t.anything ? saveMsg : !t.anything ? 'Tick something to download.'
        : sizing ? 'Still adding up file sizes. You can start now.'
          : 'One zip, saved where you choose. Nothing in your account is changed.';
      go.disabled = !t.anything;
    });
    refresh();
  }

  // Some data claude.ai's own export has is served from addresses this extension does not know yet.
  // The request log lists the addresses claude.ai's pages ask, so they can be added.
  function helpFix() {
    const status = h('div', { class: 'hint' });
    const saveLog = h('button', { class: 'btn', text: 'Save request log', onclick: async () => {
      saveLog.disabled = true;
      const log = await readRequestLog();
      saveAs(new Blob([JSON.stringify(log, null, 2)], { type: 'application/json' }), `claude-request-log-${new Date().toISOString().slice(0, 10)}.json`);
      status.textContent = `Saved ${log.requests.length + log.earlier.length} requests. Nothing from your chats is in it: only addresses, statuses and headers, with sign-in details left out.`;
      saveLog.disabled = false;
    } });
    return h('details', { class: 'helpfix' },
      h('summary', { text: 'Help find missing data' }),
      h('div', { class: 'hint', text: 'Some parts (your home chat with Claude, project memory, the library, sign-in history) come from addresses this extension does not know yet. Keep this panel open, then use claude.ai\u2019s own menus (not the address bar) to open each of those pages. Come back and save the log: it lists the addresses claude.ai asked.' }),
      h('div', { class: 'acts' }, saveLog), status);
  }

  // ---- export -----------------------------------------------------------------------------

  const warnLeaving = (e) => { e.preventDefault(); e.returnValue = ''; };

  async function startExport(say = () => {}) {
    if (exporting) return;
    const picked = summarize(scan, sel);
    if (!picked.anything) return;
    const fileName = `claude-export-${new Date().toISOString().slice(0, 10)}.zip`;
    // Say what is happening: the save window can open behind other windows or on another desktop.
    say('Choose where to save the zip in the save window. If you do not see it, look behind this window.');
    const target = await openTarget(fileName); // must be the first await: the save dialog needs the click
    say('');
    if (!target) {
      say('The save window was closed, so nothing was downloaded. Click Download to try again.');
      return;
    }

    sizeAc?.abort();
    const ac = new AbortController();
    exportAc = ac;
    exporting = true;
    phase = 'export';
    rescanBtn.disabled = true;
    const started = Date.now();
    window.addEventListener('beforeunload', warnLeaving);

    const fill = h('div', { class: 'fill' });
    const vItems = h('span', { class: 'v' });
    const vBytes = h('span', { class: 'v' });
    const vFiles = h('span', { class: 'v' });
    const vTime = h('span', { class: 'v' });
    const now = h('div', { class: 'now u' });
    const failNote = h('div', { class: 'bad', hidden: true });
    const cancel = h('button', { class: 'btn', text: 'Cancel', onclick: () => { cancel.disabled = true; cancel.textContent = 'Stopping\u2026'; ac.abort(); } });
    setView(h('div', { class: 'pane' },
      h('h2', { text: 'Exporting' }),
      h('p', { text: target.kind === 'file' ? `Writing ${target.label}. Keep this tab open until it finishes.` : 'Keep this tab open until it finishes. The zip goes to your downloads folder at the end.' }),
      h('div', { class: 'bar' }, fill),
      h('div', { class: 'stats' },
        h('span', { class: 'k', text: 'Items' }), vItems,
        h('span', { class: 'k', text: 'Written' }), vBytes,
        h('span', { class: 'k', text: 'Files in the zip' }), vFiles,
        h('span', { class: 'k', text: 'Time' }), vTime),
      now, failNote), [h('div', { class: 'acts' }, cancel)]);

    let latest = { done: 0, total: 1, bytes: 0, files: 0, failed: 0, current: '' };
    let paintTimer = null;
    const paint = () => {
      paintTimer = null;
      const p = latest;
      const items = p.total ? p.done / p.total : 0;
      const est = picked.fileBytes;
      const frac = Math.min(1, est > 5e7 ? 0.3 * items + 0.7 * Math.min(1, p.bytes / est) : items);
      fill.style.width = `${(frac * 100).toFixed(1)}%`;
      vItems.textContent = `${fmtNum(p.done)} of ${fmtNum(p.total)}`;
      vBytes.textContent = fmtBytes(p.bytes);
      vFiles.textContent = fmtNum(p.files);
      vTime.textContent = duration(Date.now() - started);
      now.textContent = p.current || '';
      failNote.hidden = !p.failed;
      failNote.textContent = p.failed ? `${plural(p.failed, 'item')} could not be downloaded so far.` : '';
      pill.textContent = `Exporting ${Math.round(frac * 100)}%`;
    };
    const onProgress = (p) => { latest = p; if (!paintTimer) paintTimer = setTimeout(paint, 150); };
    paint();
    const ticker = setInterval(paint, 1000);

    let outcome;
    try {
      const client = new Client({ signal: ac.signal });
      const zip = new ZipWriter(target.sink);
      const manifest = await new Exporter({ client, scan, selection: sel, zip, version, onProgress }).run();
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      latest = { ...latest, current: 'Finishing the zip' };
      paint();
      const blob = await zip.finish();
      await target.deliver(blob);
      outcome = { ok: true, manifest, size: zip.size, entries: zip.count, requests: client.requests };
    } catch (e) {
      try { await target.sink.abort(); } catch { /* already closed */ }
      try { await target.discard(); } catch { /* nothing to remove */ }
      outcome = { ok: false, cancelled: isAbort(e) || ac.signal.aborted, error: e };
    } finally {
      clearInterval(ticker);
      clearTimeout(paintTimer);
      window.removeEventListener('beforeunload', warnLeaving);
      exporting = false;
      pill.hidden = true;
      rescanBtn.disabled = false;
    }
    showOutcome(outcome, target, Date.now() - started);
    if (scan.orgs.some((o) => o.chats.some((c) => c.wiggle === undefined))) startSizing();
  }

  const COUNT_LABELS = [
    ['chats', 'Chats'], ['messages', 'Messages'], ['chatFiles', 'Files'], ['attachments', 'Pasted documents'], ['artifacts', 'Artifacts'],
    ['artifactVersions', 'Artifact versions'], ['projects', 'Projects'], ['projectDocs', 'Project documents'], ['projectFiles', 'Project files'],
    ['sessions', 'Claude Code sessions'], ['threads', 'Project threads'], ['libraryItems', 'Artifacts and Docs'], ['memoryFiles', 'Memory files'], ['skills', 'Skill files'], ['sharedLinks', 'Shared links'],
  ];

  function showOutcome(outcome, target, elapsed) {
    phase = 'done';
    setOpen(true);
    const back = h('button', { class: 'btn', text: 'Back to the list', onclick: () => showSelect() });
    if (!outcome.ok) {
      setView(h('div', { class: 'pane' },
        h('h2', { text: outcome.cancelled ? 'Export cancelled' : 'The export stopped' }),
        outcome.cancelled ? h('p', { text: 'No zip was saved.' }) : h('p', { class: 'bad', text: errText(outcome.error) }),
        outcome.cancelled ? null : h('p', { text: 'No zip was saved. Your ticks are kept, so you can try again.' })),
      [h('div', { class: 'acts' }, back)]);
      return;
    }
    const { manifest } = outcome;
    const stats = [];
    for (const [key, label] of COUNT_LABELS) {
      if (!manifest.counts[key]) continue;
      stats.push(h('span', { class: 'k', text: label }), h('span', { class: 'v', text: fmtNum(manifest.counts[key]) }));
    }
    stats.push(h('span', { class: 'k', text: 'Zip size' }), h('span', { class: 'v', text: fmtBytes(outcome.size) }));
    stats.push(h('span', { class: 'k', text: 'Time' }), h('span', { class: 'v', text: duration(elapsed) }));
    const failed = manifest.failed || [];
    const where = target.kind === 'file' ? `Saved as ${target.label}.` : `${target.label} was handed to your browser\u2019s downloads.`;
    const temp = target.kind === 'temp'
      ? h('div', { class: 'box' }, h('p', { text: 'A temporary copy is still held in the browser. Once the download has finished, remove it to free the space.' }),
        h('div', { class: 'acts' }, h('button', { class: 'btn', text: 'Remove the temporary copy', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; await target.cleanup(); b.textContent = 'Removed'; } })))
      : null;
    setView(h('div', { class: 'pane' },
      h('h2', { class: 'good', text: failed.length ? 'Export finished, with gaps' : 'Export finished' }),
      h('p', { class: 'u', text: `${where} Open index.md inside it to browse your chats.` }),
      h('div', { class: 'box' }, h('div', { class: 'stats' }, stats)),
      temp,
      failed.length ? h('div', { class: 'box' },
        h('div', { class: 'bad', text: `${plural(failed.length, 'item')} could not be downloaded` }),
        h('p', { text: 'They are also listed in manifest.json inside the zip.' }),
        h('div', { class: 'fails' }, failed.slice(0, 200).map((f) => h('div', { class: 'f u' }, `${f.item}: ${f.what} `, h('span', { text: `(${f.error})` }))),
          failed.length > 200 ? h('div', { class: 'f', text: `and ${fmtNum(failed.length - 200)} more` }) : null)) : null),
    [h('div', { class: 'acts' }, back)]);
  }

  removeStaleTemp();
  startScan();

  return {
    toggle: () => setOpen(!open),
    show: () => setOpen(true),
    hide: () => setOpen(false),
    get phase() { return phase; },
  };
}
