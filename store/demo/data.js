// Invented account data for the demo page, and a stand-in for claude.ai's web API that serves it.
// Nothing here comes from a real account, and the demo page makes no network requests.

const DAY = 864e5;
const NOW = Date.now();

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261125);
const pick = (list) => list[Math.floor(rand() * list.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const hex = (n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();

const PERSONAL_TITLES = [
  'Weekend trip to Lisbon', 'Sourdough starter troubleshooting', 'Explain compound interest simply', 'Birthday gift ideas for Dad',
  'Spanish practice: ordering food', 'Python script for renaming photos', 'Marathon training plan, 16 weeks', 'Cover letter review',
  'What to plant in a shady garden', 'Book recommendations for a long flight', 'Meal plan for the week', 'Understanding my electricity bill',
  'Board game rules question', 'How do heat pumps work?', 'Packing list for a hiking trip', 'Thank-you note wording',
  'Budget spreadsheet formulas', 'Guitar practice routine', 'Compare two laptops', 'Home network setup', 'Speech for a friend\u2019s wedding',
  'Recipe scaling for 12 people', 'Photo backup strategy', 'Questions to ask a landlord', 'Stretching routine for desk work',
  'Plan a surprise party', 'Summarise an article on sleep', 'Bike maintenance checklist', 'Learning plan for statistics',
  'Movie night shortlist', 'Fix a leaking tap', 'Language exchange conversation topics',
];
const TEAM_TITLES = [
  'Homepage copy, second draft', 'Q3 report outline', 'Summarise customer interview notes', 'SQL query for weekly signups',
  'Release notes for version 2.4', 'Accessibility review checklist', 'Pricing page FAQ', 'Onboarding email sequence',
  'Debug flaky checkout test', 'Feature comparison table', 'Design tokens naming', 'Meeting notes to action items',
  'Survey results analysis', 'Error message wording', 'Migration plan for the CMS', 'Job description: product designer',
  'Regex for order numbers', 'Roadmap one-pager', 'Sprint retro summary', 'API docs: authentication section',
  'Navigation labels, card sort results', 'Colour contrast fixes', 'Launch checklist', 'Support macro rewrites',
  'Dashboard metrics definitions', 'Usability test script', 'Changelog tone of voice', 'Empty state illustrations brief',
  'Churn analysis, first pass', 'Kickoff agenda', 'Form validation rules', 'Search results ranking ideas',
  'Newsletter subject lines', 'Performance budget for the landing page', 'Persona summaries', 'Icon set audit',
  'Quarterly goals draft', 'Case study outline', 'Signup funnel questions', 'Mobile menu options',
];
const VERBS = ['Draft', 'Review', 'Summarise', 'Plan', 'Outline', 'Rewrite', 'Check', 'Compare'];
const SUBJECTS = [
  'the welcome email', 'budget notes', 'landing page copy', 'the pricing table', 'interview questions', 'the release plan',
  'the user survey', 'the style guide', 'checkout copy', 'the footer links', 'the weekly update', 'the help centre article',
  'the settings page', 'test cases for sign-in', 'the team offsite', 'the data import steps',
];
const UPLOADS = ['brief.pdf', 'notes.docx', 'data.csv', 'screenshot.png', 'draft.md', 'budget.xlsx', 'photo.jpg', 'transcript.txt', 'slides.pptx', 'wireframe.png'];
const OUTPUTS = ['summary.md', 'report.docx', 'chart.png', 'cleaned-data.csv', 'plan.pdf', 'script.py', 'table.xlsx'];

function titles(base, n) {
  const out = [...base];
  const seen = new Set(out);
  while (out.length < n) {
    const t = `${pick(VERBS)} ${pick(SUBJECTS)}`;
    if (!seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out.slice(0, n);
}

function makeChats(names, { fileShare, spanDays }) {
  const chats = [];
  const files = new Map();
  for (const name of names) {
    const age = Math.pow(rand(), 1.8) * spanDays + rand() * 0.9;
    const c = { uuid: uuid(), name, created_at: iso(age + rand() * 3), updated_at: iso(age), model: 'claude-demo', is_starred: rand() < 0.06, project_uuid: null };
    chats.push(c);
    if (rand() < fileShare) {
      const list = [];
      const used = new Set();
      for (let i = between(1, 4); i > 0; i--) {
        const out = rand() < 0.45;
        const file = pick(out ? OUTPUTS : UPLOADS);
        const path = `/mnt/user-data/${out ? 'outputs' : 'uploads'}/${file}`;
        if (used.has(path)) continue;
        used.add(path);
        list.push({ path, size: Math.round(30e3 + Math.pow(rand(), 2.2) * 2.6e6), content_type: 'application/octet-stream', created_at: c.updated_at });
      }
      files.set(c.uuid, list);
    }
  }
  return { chats, files };
}

function makeOrg({ name, capabilities, titleList, fileShare, spanDays, projects = [], sessions = [], threadProjects = [], memoryFiles = [], skills = [], shares = [] }) {
  const org = { uuid: uuid(), name, capabilities };
  const { chats, files } = makeChats(titleList, { fileShare, spanDays });
  const projectList = projects.map((p) => ({
    uuid: uuid(), name: p.name, description: '', is_private: false, creator: p.by ? { uuid: uuid(), full_name: p.by } : { uuid: ACCOUNT.uuid, full_name: ACCOUNT.full_name },
    archived_at: null, created_at: iso(200), updated_at: iso(between(1, 40)), docs_count: p.docs, files_count: p.files, chats: p.chats || 0,
  }));
  // Hand some chats to the user's own projects.
  let i = 3;
  for (const p of projectList) {
    for (let n = p.chats; n > 0 && i < chats.length; n--, i += 2) chats[i].project_uuid = p.uuid;
  }
  const artifacts = new Map();
  for (const c of chats) {
    if (rand() < 0.11) {
      const id = `demo-${hex(6)}`;
      artifacts.set(c.uuid, Array.from({ length: between(1, 4) }, (_, v) => ({
        artifact_identifier: id, artifact_uuid: uuid(), artifact_type: 'text/markdown', code_language: null, title: 'Draft',
        created_at: new Date(new Date(c.updated_at).getTime() + v * 60000).toISOString(), result_state: `# Draft\n\nInvented demo content, version ${v + 1}.\n`,
      })));
    }
  }
  const channels = threadProjects.map(({ name }, n) => ({ id: `chan_${hex(20)}`, name, created_at: iso(40 + n), updated_at: iso(1 + n) }));
  return {
    org, chats, files, projects: projectList, artifacts, channels,
    sessions: [
      ...sessions.map((title, n) => ({ id: `cse_${hex(20)}`, title, created_at: iso(12 + n * 9), updated_at: iso(2 + n * 8), status: 'idle' })),
      ...threadProjects.flatMap(({ threads }, n) => {
        const root = hex(20);
        return [
          { id: `cse_${root}`, title: 'Project chat', origin: 'claude-in-hearth', channel_id: channels[n].id, created_at: iso(40 + n), updated_at: iso(1 + n), status: 'idle' },
          ...threads.map((title, k) => ({ id: `cse_${hex(20)}`, title, origin: 'claude-in-hearth', parent_session_id: `session_${root}`, created_at: iso(30 - k), updated_at: iso(2 + k), status: 'idle' })),
        ];
      }),
    ],
    memoryFiles: memoryFiles.map((path) => ({ path, display_name: path, updated_at: iso(between(1, 60)) })),
    skills: skills.map(([display_name, creator_type]) => ({ id: `skill_${hex(10)}`, display_name, creator_type, enabled: true, updated_at: iso(30) })),
    shares: shares.map((snapshot_name) => ({ uuid: uuid(), snapshot_name, created_at: iso(20), updated_at: iso(20) })),
  };
}

const ACCOUNT = { uuid: uuid(), email_address: 'alex@example.com', full_name: 'Alex Morgan' };

const WORKSPACES = [
  makeOrg({
    name: 'Juniper Studio', capabilities: ['chat', 'team'], titleList: titles(TEAM_TITLES, 86), fileShare: 0.5, spanDays: 300,
    projects: [
      { name: 'Website redesign', docs: 4, files: 0, chats: 12 },
      { name: 'Quarterly report', docs: 2, files: 0, chats: 7 },
      { name: 'Brand guidelines', docs: 6, files: 0, by: 'Sam Lee' },
      { name: 'Support playbook', docs: 9, files: 0, by: 'Dana Kim' },
    ],
    sessions: ['Fix flaky checkout test', 'Add CSV import', 'Upgrade build tooling'],
    threadProjects: [{ name: 'Launch prep', threads: ['Draft the launch email', 'Fix Safari export button', 'Compare pricing pages'] }],
    memoryFiles: ['preferences.md', 'projects/website-redesign.md', 'projects/quarterly-report.md', 'writing-style.md', 'team.md', 'tools.md'],
    skills: [['Release notes writer', 'user'], ['Brand voice check', 'user'], ['Documents', 'anthropic'], ['Spreadsheets', 'anthropic'], ['Slides', 'anthropic'], ['PDF', 'anthropic'], ['Skill creator', 'anthropic']],
    shares: ['Feature comparison table', 'Launch checklist'],
  }),
  makeOrg({
    name: 'Personal', capabilities: ['chat'], titleList: titles(PERSONAL_TITLES, 38), fileShare: 0.3, spanDays: 400,
    projects: [{ name: 'Trip planning', docs: 1, files: 0, chats: 5 }],
    memoryFiles: ['preferences.md'],
    skills: [['Documents', 'anthropic'], ['Spreadsheets', 'anthropic'], ['Slides', 'anthropic'], ['PDF', 'anthropic'], ['Skill creator', 'anthropic']],
  }),
];

// ---- the stand-in API -----------------------------------------------------------------------

const NOISE = new Uint8Array(1 << 20);
for (let i = 0; i < NOISE.length; i += 65536) crypto.getRandomValues(NOISE.subarray(i, i + 65536));
function bytes(n) {
  const parts = [];
  for (let left = n; left > 0; left -= NOISE.length) parts.push(left >= NOISE.length ? NOISE : NOISE.subarray(0, left));
  return new Response(new Blob(parts), { status: 200, headers: { 'content-length': String(n), 'content-type': 'application/octet-stream' } });
}
const J = (v) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
const notFound = () => new Response('{"error":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } });

function chatDetail(c) {
  const msgs = [];
  let parent = '00000000-0000-4000-8000-000000000000';
  const t0 = new Date(c.created_at).getTime();
  const turns = between(2, 7);
  for (let i = 0; i < turns * 2; i++) {
    const human = i % 2 === 0;
    const m = {
      uuid: uuid(), sender: human ? 'human' : 'assistant', created_at: new Date(t0 + i * 45000).toISOString(), parent_message_uuid: parent,
      content: [{ type: 'text', text: human ? `Invented demo question ${i / 2 + 1} about \u201c${c.name}\u201d.` : 'Invented demo answer. This text stands in for a real reply.' }],
      attachments: [], files: [],
    };
    msgs.push(m);
    parent = m.uuid;
  }
  return { ...c, chat_messages: msgs, current_leaf_message_uuid: parent };
}

function orgRoute(w, rest, q, init, state) {
  const page = (list) => { const o = Number(q.get('offset') || 0); return list.slice(o, o + Number(q.get('limit') || 100)); };
  let m;
  if (!rest) return J(w.org);
  if (rest === '/chat_conversations_v2') return J(page(w.chats));
  if (rest === '/projects') return J(page(w.projects.map(({ docs_count, files_count, chats, ...p }) => p)));
  if ((m = rest.match(/^\/projects\/([^/]+)$/))) {
    const p = w.projects.find((x) => x.uuid === m[1]);
    return p ? J({ ...p, prompt_template: 'Invented demo instructions for this project.' }) : notFound();
  }
  if ((m = rest.match(/^\/projects\/([^/]+)\/docs$/))) {
    const p = w.projects.find((x) => x.uuid === m[1]);
    return J(Array.from({ length: p?.docs_count || 0 }, (_, i) => ({ uuid: uuid(), file_name: `document-${i + 1}.md`, content: 'Invented demo document.\n', created_at: iso(90) })));
  }
  if (/^\/projects\/[^/]+\/(files|syncs)$/.test(rest)) return J([]);
  if (rest === '/user_artifacts') return J({ artifacts: [...w.artifacts].map(([chat, v]) => ({ uuid: v[0].artifact_uuid, chat_conversation_uuid: chat })), next_cursor: null });
  if (rest === '/memory') return J({ memory: q.get('project_uuid') ? 'Invented demo project memory.\n' : (w.memoryFiles.length ? 'Invented demo memory summary.\n' : ''), updated_at: iso(3) });
  if (rest === '/melange/list') return J({ data: w.memoryFiles });
  if (rest === '/melange/read') return J({ content: 'Invented demo memory file.\n' });
  if (rest === '/skills/list-skills') return J({ skills: w.skills });
  if (rest === '/skills/download-dot-skill-file') return bytes(18000);
  if (rest === '/shares') return J(w.shares);
  if (/^\/chat_snapshots\//.test(rest)) return J({ snapshot_name: 'Demo', chat_messages: [] });
  if ((m = rest.match(/^\/conversations\/([^/]+)\/wiggle\/list-files$/))) return w.files.has(m[1]) ? J({ files_metadata: w.files.get(m[1]) }) : notFound();
  if ((m = rest.match(/^\/conversations\/([^/]+)\/wiggle\/download-file$/))) {
    const f = (w.files.get(m[1]) || []).find((x) => x.path === q.get('path'));
    return f ? bytes(f.size) : notFound();
  }
  if ((m = rest.match(/^\/chat_conversations\/([^/]+)$/))) {
    const c = w.chats.find((x) => x.uuid === m[1]);
    if (!c) return notFound();
    state.chatReads++;
    return J(chatDetail(c));
  }
  if ((m = rest.match(/^\/artifacts\/([^/]+)\/versions$/))) return J({ artifact_versions: w.artifacts.get(m[1]) || [] });
  return notFound();
}

function route(url, init, state) {
  const path = url.pathname;
  const q = url.searchParams;
  if (path === '/api/account') return J(ACCOUNT);
  if (path === '/api/organizations') return J(WORKSPACES.map((w) => w.org));
  let m = path.match(/^\/api\/organizations\/([^/]+)(\/.*)?$/);
  if (m) {
    const w = WORKSPACES.find((x) => x.org.uuid === m[1]);
    return w ? orgRoute(w, m[2] || '', q, init, state) : notFound();
  }
  if (path === '/v1/code/sessions') {
    const w = WORKSPACES.find((x) => x.org.uuid === init.headers?.['x-organization-uuid']);
    return J({ data: q.get('statuses') || !w ? [] : w.sessions, next_cursor: null });
  }
  if (path === '/v1/code/channels') {
    const w = WORKSPACES.find((x) => x.org.uuid === init.headers?.['x-organization-uuid']);
    return J({ data: w ? w.channels : [] });
  }
  if (/^\/v1\/sessions\//.test(path)) return J({ session_status: 'idle' });
  if (/^\/v1\/code\/sessions\/[^/]+\/events$/.test(path)) return J({ data: [], next_cursor: null });
  return notFound();
}

// Replaces fetch and the save dialog on the demo page. latency: milliseconds per request.
// holdAfterChats: after this many chats have been read, every later request waits forever, which
// freezes an export part-way so it can be photographed.
export function installDemo({ latency = 0, holdAfterChats = Infinity } = {}) {
  const state = { chatReads: 0, held: false };
  const never = new Promise(() => {});
  window.fetch = async (input, init = {}) => {
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (state.chatReads >= holdAfterChats) { state.held = true; await never; }
    if (latency) await new Promise((r) => setTimeout(r, latency * (0.5 + Math.random())));
    return route(new URL(typeof input === 'string' ? input : input.url, location.href), init, state);
  };
  window.showSaveFilePicker = async ({ suggestedName }) => ({
    name: suggestedName,
    createWritable: async () => ({ write: async () => {}, seek: async () => {}, truncate: async () => {}, close: async () => {}, abort: async () => {} }),
    remove: async () => {},
  });
  return state;
}
