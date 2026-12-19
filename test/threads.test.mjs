// Projects with threads, scheduled task runs and Cowork sessions are found and exported.
//   node test/threads.test.mjs
import assert from 'node:assert/strict';

globalThis.location = { href: 'https://claude.ai/new', origin: 'https://claude.ai' };
const { Client } = await import('../src/api.js');
const { scanAccount } = await import('../src/scan.js');
const { defaultSelection, summarize, summaryText } = await import('../src/selection.js');
const { Exporter } = await import('../src/export.js');

const ORG = 'org-1';
const CHAN = 'chan_01ABCdefGHI';
const HOME = 'chan_01HOMEhomeHOMEhome';
const sess = (id, extra) => ({ id: `cse_${id}`, title: `Session ${id}`, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', status: 'idle', ...extra });
const PLAIN = [sess('plain')];
const HIDDEN = [
  sess('coord0000000000000', { title: 'Coordinator', origin: 'claude-in-hearth' }),
  sess('thread1', { title: 'Fix Safari export button', origin: 'claude-in-hearth', parent_session_id: 'session_coord0000000000000' }),
  sess('sched', { title: 'Nightly report', origin: 'scheduled_trigger', tags: ['config:hearth-routine-fire'] }),
  sess('cowork', { title: 'Sort my files', tags: ['cowork-remote'] }),
];
const wake = (from, text, id) => `<wake reason="mention">\n  <project id="${CHAN}" name="My &amp; project" type="project">\n    <thread ts="cmsg_root">\n      <message trigger="true" from="${from}" trust="principal" author="Dana" id="${id}" sent-at="2026-12-01T10:00:00Z">${text}</message>\n    </thread>\n  </project>\n</wake>`;
const EVENTS = {
  cse_coord0000000000000: [{ created_at: '2026-12-01T10:00:01Z', user: { internal_anthropic_catchall: { inbound_origin: 'hearth_human', message: { role: 'user', content: wake('human', 'Please start a thread', 'cmsg_a') } } } }],
  cse_thread1: [
    { created_at: '2026-12-01T10:00:02Z', user: { internal_anthropic_catchall: { inbound_origin: 'hearth_human', message: { role: 'user', content: wake('human', 'The export button &lt;b&gt; does nothing', 'cmsg_b') } } } },
    { created_at: '2026-12-01T10:00:03Z', user: { internal_anthropic_catchall: { inbound_origin: 'hearth_agent', message: { role: 'user', content: '<relay from="coordinator"><note>secret coordinator note</note></relay>' } } } },
    { created_at: '2026-12-01T10:00:04Z', assistant: { internal_anthropic_catchall: { message: { role: 'assistant', content: [
      { type: 'tool_use', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_use', name: 'mcp__hearthbot__post_message', input: { text: 'Fixed it in PR 12.' } },
      { type: 'tool_use', name: 'mcp__hearthbot__request_decision', input: { question: 'Ship it?', options: [{ label: 'Yes', consequence: 'ships' }, { label: 'No', consequence: 'waits' }], recommended: 0 } },
    ] } } } },
  ],
};

const seen = [];
const ok = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
const nf = () => new Response('not found', { status: 404 });
async function fakeFetch(input, init = {}) {
  const url = new URL(input, location.href);
  const p = url.pathname, q = url.searchParams;
  seen.push(p + url.search);
  if (p === '/api/account') return ok({ uuid: 'u1', email_address: 'dana@example.com' });
  if (p === '/api/organizations') return ok([{ uuid: ORG, name: 'Personal', capabilities: ['chat'] }]);
  if (p === '/v1/code/sessions') {
    if (q.get('statuses')) return ok({ data: [] });
    if (q.get('exclude_tags') === '-') return ok({ data: [...PLAIN, ...HIDDEN.slice(0, 2), HIDDEN[3]] });
    if (q.get('include_trigger_sessions')) return ok({ data: [...PLAIN, HIDDEN[2]] });
    if (q.get('tags')) return new Response('bad', { status: 400 });
    return ok({ data: PLAIN });
  }
  if (p === '/v1/code/channels') return ok({ data: [{ id: CHAN, name: 'My & project', members: [{ account_uuid: 'u1', role: 'owner' }] }] });
  if (p === '/v1/code/sessions/agent_owned') return ok({ data: [sess('home0000000000000', { title: 'Home chat', origin: 'claude-in-hearth', created_for_hearth_channel_id: HOME })] });
  if (p === `/v1/code/channels/${HOME}`) return q.get('include_ended_chat') ? ok({ channel: { id: HOME, content: { name: 'Claude' }, channel_session_id: 'session_home0000000000000', agent: { agent_id: 'cagt_1', name: 'Channel Root' } } }) : nf();
  if (p === '/v1/code/project-conversions' && q.get('channel_id') === CHAN) return ok({ data: [{ conversation_uuid: 'c-moved', name: 'Moved chat' }] });
  if (p === `/api/organizations/${ORG}/chat_conversations_v2`) return ok(q.get('umber_sparrow_rows') && q.get('offset') === '0' ? [{ uuid: 'c-moved', name: 'Moved chat', updated_at: '2026-12-01T00:00:00Z' }] : []);
  if (p === `/api/organizations/${ORG}/projects_v2`) return ok({ data: q.get('is_archived') === 'false' && q.get('offset') === '0' ? [{ uuid: 'p-start', name: 'How to use Claude', is_starter_project: true }] : [] });
  if (p === `/api/organizations/${ORG}/chat_conversations/c-moved`) return ok({ uuid: 'c-moved', name: 'Moved chat', chat_messages: [] });
  if (p === `/api/organizations/${ORG}/projects/p-start`) return ok({ uuid: 'p-start', name: 'How to use Claude', prompt_template: '' });
  if (p === `/api/organizations/${ORG}/projects/p-start/docs`) return ok([]);
  if (p === '/api/frame/frames') return ok({ frames: q.get('cursor') ? [] : [{ id: 'frm-2', title: 'Notes doc' }], next_cursor: q.get('cursor') ? null : 'x' });
  if (p === '/api/frame/resident/frm-2') return ok({ id: 'frm-2', title: 'Notes doc' });
  let m;
  if ((m = p.match(/^\/v1\/code\/sessions\/([^/]+)\/events$/))) return ok({ data: EVENTS[m[1]] || [] });
  if (p.startsWith('/v1/sessions/')) return ok({ session_status: 'idle' });
  if (p === `/v1/code/channels/${CHAN}`) return ok({ id: CHAN, name: 'My & project', instructions: 'be brief', ambient_session_id: 'session_coord0000000000000' });
  if (p === `/v1/code/channels/${CHAN}/timeline`) return ok({ data: [{ id: 'cmsg_1', text: 'hi' }, { id: 'cmsg_2', bound_session_id: 'session_unlisted00000000000' }] });
  if (p === '/v1/code/sessions/session_unlisted00000000000') return ok({ response_shape: { id: 'cse_unlisted00000000000', title: 'Thread the list left out', created_at: '2026-12-01T11:00:00Z', created_for_hearth_channel_id: CHAN } });
  if (p === '/v1/code/sessions/session_coord0000000000000') return ok({ id: 'cse_coord0000000000000', title: 'Ambient' });
  if (p === `/v1/code/memory/channel/${CHAN}/memories`) return ok({ data: [{ id: 'mem_1', path: '/MEMORY.md' }] });
  if (p === `/v1/code/memory/channel/${CHAN}/memories/mem_1`) return ok({ id: 'mem_1', path: '/MEMORY.md', content: '# Notes' });
  if (p === '/v1/code/triggers') return ok({ data: [{ id: 'trig_1', name: 'Nightly report' }] });
  if (p === `/v1/environment_providers/private/organizations/${ORG}/environments`) return ok({ environments: [{ id: 'env_1', name: 'Default' }] });
  if (p === '/api/frame/artifacts') return ok({ artifacts: q.get('cursor') ? [] : [{ uuid: 'art-1', title: 'PR audit', updated_at: '2026-12-01T00:00:00Z' }] });
  if (p === '/api/frame/resident/art-1') return ok({ uuid: 'art-1', title: 'PR audit', versions: [] });
  return nf();
}

const client = new Client({ fetchImpl: fakeFetch });
const scan = await scanAccount(client);
const org = scan.orgs[0];
assert.deepEqual(org.warnings, [], 'a filter the server refuses is not a warning');
const kinds = Object.fromEntries(org.sessions.map((s) => [s.id, s.kind]));
assert.deepEqual(kinds, { cse_plain: 'code', cse_coord0000000000000: 'project', cse_thread1: 'project', cse_sched: 'scheduled', cse_cowork: 'cowork', cse_unlisted00000000000: 'project', cse_home0000000000000: 'project' });
assert.ok(org.chats.some((c) => c.uuid === 'c-moved'), 'a moved chat that the plain list left out is found');
assert.ok(org.projects.some((p) => p.uuid === 'p-start' && p.starter), 'the starter project from projects_v2 is found');
const home = org.channels.find((c) => c.id === HOME);
assert.equal(home?.name, 'Claude', 'the home chat, which the project list leaves out, is found from its session');
assert.ok(seen.includes('/v1/code/channels?scope=joined&include_members=true&include_archived=true&limit=200'), 'the project list is asked for the way claude.ai asks');
assert.equal(org.sessions.find((x) => x.id === 'cse_unlisted00000000000').title, 'Thread the list left out', 'a session fetched by id is unwrapped');
assert.equal(org.threadGroups.length, 2, 'the listed project and the home chat');
assert.equal(org.threadGroups.find((x) => x.id === HOME).root.id, 'cse_home0000000000000');
const g = org.threadGroups.find((x) => x.id === CHAN);
assert.equal(g.name, 'My & project');
assert.equal(g.root.id, 'cse_coord0000000000000');
assert.deepEqual(g.threads.map((t) => t.id).sort(), ['cse_thread1', 'cse_unlisted00000000000'], 'a thread named only in the timeline is found');

const sel = defaultSelection(scan);
assert.match(summaryText(summarize(scan, sel)), /3 Claude Code sessions · 4 project threads/);

const files = new Map();
const zip = { sink: { seekable: false }, size: 0, count: 0, add: async (name, data) => { files.set(name, data); return name; } };
const manifest = await new Exporter({ client, scan, selection: sel, zip }).run();
assert.deepEqual(manifest.failed, []);
const names = [...files.keys()];
const base = `Personal/projects-with-threads/My & project [${CHAN.slice(5, 13)}]`;
for (const n of ['project.json', 'project-details.json', 'memory/memory.json', 'memory/MEMORY.md', 'timeline.json', 'project-chat.md', 'project-chat/thread.md', 'project-chat/events.jsonl']) assert.ok(names.includes(`${base}/${n}`), `${base}/${n}`);
const threadMd = names.find((n) => n.startsWith(`${base}/threads/`) && n.includes('Fix Safari') && n.endsWith('/thread.md'));
assert.ok(threadMd, 'thread folder');
const md = files.get(threadMd);
assert.match(md, /## Dana/);
assert.match(md, /The export button <b> does nothing/);
assert.match(md, /Fixed it in PR 12\./);
assert.match(md, /1\. \*\*Yes\*\* \(recommended\)/);
assert.doesNotMatch(md, /secret coordinator note/, 'notes between Claude sessions are not the person\'s messages');
assert.ok(names.some((n) => /^Personal\/claude-code-sessions\/.*Nightly report/.test(n)), 'scheduled task run exported');
assert.ok(names.some((n) => /^Personal\/claude-code-sessions\/.*Sort my files/.test(n)), 'Cowork session exported');
assert.ok(names.includes('Personal/settings/claude-code-scheduled-tasks.json'));
assert.ok(names.includes('Personal/library/artifacts.json'));
assert.ok(names.includes('Personal/settings/claude-code-environments.json'));
assert.ok(names.some((n) => /^Personal\/library\/items\/PR audit \[art1\]\.json$/.test(n)), 'each library item has its record');
assert.equal(manifest.counts.threads, 4);
for (const n of ['memberships.json', 'moved-chats.json']) assert.ok(names.includes(`${base}/${n}`), n);
const homeBase = `Personal/projects-with-threads/Claude [${HOME.slice(5, 13)}]`;
assert.ok(names.includes(`${homeBase}/agent.json`), 'the home chat\'s agent');
assert.ok(names.includes(`${homeBase}/project-chat/thread.md`), 'the home chat\'s conversation');
assert.ok(names.includes('Personal/settings/routines.json'));
assert.ok(names.includes('Personal/settings/routine-runs.json'));
assert.ok(names.includes('Personal/library/frames.json'));
assert.ok(names.some((n) => /^Personal\/library\/items\/Notes doc/.test(n)), 'an item only in the compact library list is exported');
assert.ok(manifest.not_available.some((x) => x.item === 'Project memory: Claude'), 'project memory that cannot be read is recorded');
assert.equal(files.get(`${base}/memory/MEMORY.md`), '# Notes', 'a memory file is saved with its text');
assert.ok(manifest.not_available.some((x) => x.item === 'claude-code-webhook-triggers.json' && /404/.test(x.error)), 'a part claude.ai declined is recorded with its reason');
assert.ok(seen.some((u) => u.includes('/plugins/list-plugins?enabled_only=true')), 'only the plugins that are turned on are asked for');
assert.ok(seen.some((u) => u.startsWith('/api/frame/artifacts?rel=all&empty=exclude')), 'the library is asked for the way claude.ai asks');
assert.equal(manifest.counts.sessions, 3);
assert.equal(manifest.counts.projectsWithThreads, 2);
assert.ok(seen.every((u) => !/^https?:/.test(u)), 'requests stay relative to the site');

// A project list that refuses the paging parameter is asked again plainly; refusing both is not a warning.
for (const refuse of ['scope', 'all']) {
  const c = new Client({ fetchImpl: async (input, init) => {
    const u = String(input);
    if (u.startsWith('/v1/code/channels') && !u.includes(CHAN) && (refuse === 'all' || u.includes('scope='))) return new Response('bad', { status: 400 });
    return fakeFetch(input, init);
  } });
  const r = (await scanAccount(c)).orgs[0];
  assert.deepEqual(r.warnings, [], `no warning when the project list refuses ${refuse}`);
  assert.equal(r.channels.filter((x) => x.id === CHAN).length, refuse === 'all' ? 0 : 1);
  assert.equal(r.threadGroups.length, 2, 'threads are still grouped from the sessions');
  assert.ok(r.threadGroups.some((x) => x.threads.length >= 1));
}

// A filtered list that keeps failing does not lose the sessions already found.
const flaky = new Client({ fetchImpl: async (input, init) => (String(input).includes('include_trigger_sessions') ? new Response('down', { status: 503, headers: { 'retry-after': '0' } }) : fakeFetch(input, init)) });
flaky.fetch = ((orig) => (url, init) => orig.call(flaky, url, init, { tries: 1 }))(flaky.fetch);
const scan2 = await scanAccount(flaky);
assert.equal(scan2.orgs[0].sessions.length, 6, 'all sessions but the scheduled run are kept');
assert.equal(scan2.orgs[0].warnings.length, 1);

console.log(`threads: ${names.length} zip entries, ${manifest.counts.threads} project threads, ${manifest.counts.sessions} sessions`);
