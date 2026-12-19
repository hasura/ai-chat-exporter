// Checks the export against claude.ai's own data export ("Export data" in Settings): for each kind
// of data the app's export has, the extension's export must hold it too, or say why it cannot.
// The fake server answers with the shapes claude.ai returns; every name and id here is made up.
//   node test/app-parity.test.mjs
import assert from 'node:assert/strict';

globalThis.location = { href: 'https://claude.ai/new', origin: 'https://claude.ai' };
const { Client } = await import('../src/api.js');
const { scanAccount } = await import('../src/scan.js');
const { defaultSelection } = await import('../src/selection.js');
const { Exporter } = await import('../src/export.js');

const ORG = 'org-9';
const WORK = 'chan_01WORKworkWORKwork';
const HOME = 'chan_01HOMEhomeHOMEhome';
const AGENT = 'cagt_01AGENTagentAGENT';
const sess = (id, extra) => ({ id: `cse_${id}`, title: `Session ${id}`, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', status: 'idle', ...extra });
const me = { account_id: 'user_01ME', role: 'owner', joined_at: '2026-12-01T00:00:00Z' };
// The project list holds the members; the project's own record holds an empty list.
const workListed = { id: WORK, name: 'Work project', agent_id: AGENT, channel_session_id: 'cse_work00000000000000', members: [me], membership: me, guests: [], groups: [] };
const SESSIONS = [
  sess('work00000000000000', { title: 'Work project chat', origin: 'claude-in-hearth', created_for_hearth_channel_id: WORK }),
  sess('run1', { title: 'Morning brief', origin: 'scheduled_trigger', trigger_id: 'trig_1' }),
];
const HOME_SESSION = sess('home00000000000000', { title: 'Home chat', origin: 'claude-in-hearth', created_for_hearth_channel_id: HOME });

const seen = [];
const ok = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
const nf = () => new Response('{"error":"not found"}', { status: 404 });
async function fakeFetch(input, init = {}) {
  const url = new URL(input, location.href);
  const p = url.pathname, q = url.searchParams;
  const h = init.headers || {};
  seen.push(`${init.method || 'GET'} ${p}${url.search}`);
  const B = `/api/organizations/${ORG}`;
  if (p === '/api/account') return ok({ uuid: 'u9', email_address: 'someone@example.com' });
  if (p === '/api/organizations') return ok([{ uuid: ORG, name: 'Example', capabilities: ['chat'] }]);
  // Chats: the plain list leaves out a chat that was moved; claude.ai's sidebar list has it.
  if (p === `${B}/chat_conversations_v2`) return ok(q.get('umber_sparrow_rows') && q.get('offset') === '0' ? [{ uuid: 'chat-moved', name: 'Moved chat', updated_at: '2026-12-01T00:00:00Z' }] : []);
  if (p === `${B}/chat_conversations/chat-moved`) return ok({ uuid: 'chat-moved', name: 'Moved chat', chat_messages: [{ uuid: 'm1', sender: 'human', text: 'hello', content: [{ type: 'text', text: 'hello' }], created_at: '2026-12-01T00:00:00Z' }] });
  // Classic projects: only projects_v2 lists the starter project.
  if (p === `${B}/projects_v2`) return ok({ data: q.get('is_archived') === 'false' && q.get('offset') === '0' ? [{ uuid: 'proj-start', name: 'How to use Claude', is_starter_project: true }] : [] });
  if (p === `${B}/projects/proj-start`) return ok({ uuid: 'proj-start', name: 'How to use Claude', prompt_template: 'Be helpful.' });
  if (p === `${B}/projects/proj-start/docs`) return ok([{ uuid: 'doc-1', file_name: 'Getting started.md', content: '# Start here' }]);
  // Sessions. The home chat's session is only in the agent-owned list.
  if (p === '/v1/code/sessions') return ok({ data: q.get('statuses') ? [] : SESSIONS });
  if (p === '/v1/code/sessions/agent_owned') return ok({ data: [HOME_SESSION] });
  if (/^\/v1\/code\/sessions\/[^/]+\/events$/.test(p)) return ok({ data: [] });
  // Projects with threads. The home chat is not in the list; its record is read by id.
  if (p === '/v1/code/channels') return ok({ data: [workListed] });
  if (p === `/v1/code/channels/${WORK}`) return ok({ channel: { ...workListed, members: [] } });
  if (p === `/v1/code/channels/${HOME}`) return q.get('include_ended_chat') ? ok({ channel: { id: HOME, name: 'Claude', agent_id: AGENT, channel_session_id: 'cse_home00000000000000', members: [me] } }) : nf();
  if (p === `/v1/code/channels/${WORK}/timeline` || p === `/v1/code/channels/${HOME}/timeline`) return ok({ data: [{ id: 'cmsg_1', body: 'Hi Claude', created_at: '2026-12-01T00:00:00Z' }] });
  // The file list answers one folder at a time, as claude.ai's does.
  if (p === `/v1/code/channels/${WORK}/files:list` && init.method === 'POST') {
    const path = JSON.parse(init.body || '{}').path || '';
    if (!path) return ok({ cursor: '', entries: [{ path: 'Moved chats', is_directory: true, size_bytes: '0' }] });
    if (path === 'Moved chats') return ok({ cursor: '', entries: [{ path: 'Moved chats/plan.md', is_directory: false, size_bytes: '120' }] });
    return ok({ cursor: '', entries: [] });
  }
  if (p === '/v1/code/project-conversions' && q.get('channel_id') === WORK) return ok({ data: [{ conversation_uuid: 'chat-moved', name: 'Moved chat' }] });
  // Project memory, the way the project's Memory settings page reads it: the list, then each file.
  if (p === `/v1/code/memory/channel/${WORK}/memories`) return ok({ data: [{ id: 'mem_1', path: '/MEMORY.md' }, { id: 'mem_2', path: '/notes/plan.md' }] });
  if (p.startsWith(`/v1/code/memory/channel/${WORK}/memories/`)) { const mid = p.split('/').pop(); return ok({ memory: { id: mid, path: mid === 'mem_1' ? '/MEMORY.md' : '/notes/plan.md', content: `text of ${mid}` } }); }
  if (p === '/api/auth/sessions/list-active') return ok({ sessions: [{ created_at: '2026-12-18T06:12:14Z', device: 'Chrome on Mac' }] });
  if (p === `/v1/code/agents/${AGENT}`) return ok({ agent: { id: AGENT, display_name: 'Channel Root', memory_store_id: 'memstore_01X' } });
  // Routines answer only with their beta flag, the way claude.ai asks.
  if (p === '/v1/code/triggers') {
    if (!String(h['anthropic-beta'] || '').includes('ccr-triggers-')) return nf();
    // The lists can come back empty for a project's routines; each one is still read by its id.
    return ok({ data: [], has_more: false });
  }
  if (p === '/v1/code/triggers/trig_1') {
    if (!String(h['anthropic-beta'] || '').includes('ccr-triggers-')) return nf();
    return ok({ id: 'trig_1', name: 'Morning brief', cron_expression: '14 0 * * *', enabled: true });
  }
  // The library, asked for the way claude.ai's library page asks.
  if (p === '/api/frame/artifacts') return q.get('kind') ? nf() : ok({ artifacts: q.get('cursor') ? [] : [{ uuid: 'art-1', title: 'Audit page', kind: 'page' }] });
  if (p === '/api/frame/frames') return ok({ frames: [{ id: 'doc-2', title: 'Plan doc', kind: 'document' }] });
  if (p === '/api/frame/resident/art-1' || p === '/api/frame/resident/doc-2') return ok({ id: p.split('/').pop() });
  return nf();
}

const client = new Client({ fetchImpl: fakeFetch });
const scan = await scanAccount(client);
const files = new Map();
const zip = { sink: { seekable: false }, size: 0, count: 0, add: async (name, data) => { files.set(name, data); return name; } };
const manifest = await new Exporter({ client, scan, selection: defaultSelection(scan), zip }).run();
const names = [...files.keys()];
const has = (re) => names.some((n) => re.test(n));
const text = (re) => files.get(names.find((n) => re.test(n)) || '') || '';
const W = /^Example\/projects-with-threads\/Work project \[/;
const H = /^Example\/projects-with-threads\/Claude \[/;

// The comparison table: what claude.ai's own export has, and how the extension's export holds it.
const table = [
  ['Home "Claude" chat and its messages', () => has(new RegExp(`${H.source}.*project-chat\\.md$`)) && /Hi Claude/.test(text(new RegExp(`${H.source}.*project-chat\\.md$`)))],
  ['Project file list (names and sizes)', () => /Moved chats\/plan\.md/.test(text(new RegExp(`${W.source}.*project-files\\.json$`)))],
  ['Routines with their schedules', () => /14 0 \* \* \*/.test(text(/^Example\/settings\/routines\.json$/))],
  ['Routine runs', () => /trig_1/.test(text(/^Example\/settings\/routine-runs\.json$/))],
  ['Agents', () => /Channel Root/.test(text(new RegExp(`${W.source}.*agent\\.json$`)))],
  ['Project memberships', () => /user_01ME/.test(text(new RegExp(`${W.source}.*memberships\\.json$`)))],
  ['Library list of Artifacts and Docs', () => /Audit page/.test(text(/^Example\/library\/artifacts\.json$/)) && /Plan doc/.test(text(/^Example\/library\/artifacts\.json$/))],
  ['Starter project "How to use Claude" with its doc', () => has(/^Example\/projects\/How to use Claude \[.*Getting started/)],
  ['Chats moved into a project', () => has(/^Example\/chats\/.*Moved chat/) && /chat-moved/.test(text(new RegExp(`${W.source}.*moved-chats\\.json$`)))],
  ['Project memory files with their text', () => files.get(names.find((n) => W.test(n) && n.endsWith('/memory/MEMORY.md'))) === 'text of mem_1' && files.get(names.find((n) => W.test(n) && n.endsWith('/memory/notes/plan.md'))) === 'text of mem_2'],
  ['Sign-in history (where you are signed in)', () => /Chrome on Mac/.test(text(/^Example\/settings\/signed-in-sessions\.json$/))],
];
const rows = table.map(([what, check]) => [what, !!check()]);
console.log(rows.map(([w, r]) => `  ${r ? 'ok  ' : 'MISS'}  ${w}`).join('\n'));
for (const [what, result] of rows) assert.ok(result, `missing from the export: ${what}`);
assert.deepEqual(manifest.failed, [], 'nothing failed');
assert.ok(seen.includes(`POST /v1/code/channels/${WORK}/files:list`), 'the file list is only read');
assert.ok(seen.every((u) => /^(GET|POST) \//.test(u)), 'requests stay on the site');
console.log(`app parity: ${rows.length} of ${table.length} items from the app's export are in the extension's export`);
