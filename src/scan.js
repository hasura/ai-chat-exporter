// Phase 1: find out what the account holds, without downloading any of it yet.
import { orgBase, codeHeaders, duetHeaders, pageAll, ApiError } from './api.js';
import { pool, sanitize, shortId, errText } from './util.js';
import { projectIdsIn } from './render.js';

const isAbort = (e) => e?.name === 'AbortError';

export async function scanAccount(client, onProgress = () => {}) {
  let account;
  let orgList;
  try {
    [account, orgList] = await Promise.all([client.json('/api/account'), client.json('/api/organizations')]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) throw new Error('You are not signed in to claude.ai in this tab. Sign in, then scan again.');
    throw e;
  }
  const orgs = (orgList || []).filter((o) => (o.capabilities || []).includes('chat'));
  const usedDirs = new Set();
  const result = {
    scannedAt: new Date().toISOString(),
    account: { uuid: account.uuid, email: account.email_address || account.email || '', name: account.full_name || account.display_name || '' },
    orgs: [],
  };
  for (const o of orgs) {
    let dir = sanitize(o.name || 'Organization', 60);
    if (usedDirs.has(dir.toLowerCase())) dir = `${dir} [${shortId(o.uuid)}]`;
    usedDirs.add(dir.toLowerCase());
    result.orgs.push({
      uuid: o.uuid, name: o.name || 'Organization', dir, capabilities: o.capabilities || [],
      chats: [], projects: [], artifactCount: 0, artifactChats: new Set(), memory: { chars: 0, entries: [] },
      skills: [], sessions: [], channels: [], namedChannels: new Set(), duet: null, duetChannels: new Set(), shares: [], warnings: [], sizing: { done: 0, total: 0, state: 'idle', bytes: 0, files: 0 },
    });
  }
  await Promise.all(result.orgs.map((org) => scanOrg(client, result.account, org, onProgress)));
  return result;
}

async function scanOrg(client, account, org, onProgress) {
  const B = orgBase(org.uuid);
  const part = async (label, fn) => {
    try { await fn(); } catch (e) {
      if (isAbort(e)) throw e;
      // 403/404 mean the feature is not available for this organization: not worth a warning.
      if (!(e instanceof ApiError && (e.status === 403 || e.status === 404))) org.warnings.push(`Could not read ${label}: ${errText(e)}`);
    }
    onProgress(org, label);
  };

  await Promise.all([
    part('chats', async () => {
      const rows = (b) => (Array.isArray(b) ? b : b?.data);
      const chats = await pageAll(client, (limit, offset) => `${B}/chat_conversations_v2?limit=${limit}&offset=${offset}`, rows);
      // The plain list can leave out chats that were moved (into a project, or out of one) and archived
      // chats. Ask the way claude.ai's own pages ask too, and keep every chat once.
      const seen = new Set(chats.map((c) => c.uuid));
      for (const extra of ['&umber_sparrow_rows=true', '&archived=true']) {
        try {
          for (const c of await pageAll(client, (limit, offset) => `${B}/chat_conversations_v2?limit=${limit}&offset=${offset}${extra}`, rows)) {
            if (c?.uuid && !seen.has(c.uuid)) { seen.add(c.uuid); chats.push(c); }
          }
        } catch (e) { if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e; }
      }
      org.chats = chats.map((c) => ({
        uuid: c.uuid, name: c.name || '', created_at: c.created_at, updated_at: c.updated_at, model: c.model,
        is_starred: !!c.is_starred, platform: c.platform, project_uuid: c.project_uuid || c.project?.uuid || null,
        wiggle: undefined, fileBytes: null, fileCount: null,
      })).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    }),
    part('projects', async () => {
      const rows = (b) => (Array.isArray(b) ? b : b?.data || b?.projects);
      let projects = [];
      let refused = null;
      try { projects = await pageAll(client, (limit, offset) => `${B}/projects?include_harmony_projects=true&limit=${limit}&offset=${offset}`, rows); } catch (e) {
        if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
        refused = e;
      }
      // claude.ai's project page lists your projects with projects_v2, which also holds starter and
      // archived projects that the older list can leave out.
      const seen = new Set(projects.map((p) => p.uuid));
      for (const extra of ['&is_archived=false&include_has_archived=true', '&is_archived=true']) {
        try {
          for (const p of await pageAll(client, (limit, offset) => `${B}/projects_v2?limit=${limit}&offset=${offset}&filter=is_creator&order_by=latest_activity${extra}`, rows)) {
            if (p?.uuid && !seen.has(p.uuid)) { seen.add(p.uuid); projects.push(p); }
          }
        } catch (e) { if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e; }
      }
      if (refused && !projects.length) throw refused;
      org.projects = projects.map((p) => ({
        uuid: p.uuid, name: p.name || 'Untitled project', description: p.description || '', is_private: !!p.is_private,
        mine: !p.creator?.uuid || p.creator.uuid === account.uuid, creatorName: p.creator?.full_name || '',
        archived: !!(p.archived_at || p.is_archived), starter: !!p.is_starter_project, created_at: p.created_at, updated_at: p.updated_at, docs_count: null, files_count: null,
      }));
      await pool(org.projects, 4, async (p) => {
        try {
          const d = await client.json(`${B}/projects/${p.uuid}`);
          p.docs_count = d.docs_count ?? null;
          p.files_count = d.files_count ?? null;
          p.hasInstructions = !!d.prompt_template;
        } catch (e) { if (isAbort(e)) throw e; }
      });
    }),
    part('artifacts', async () => {
      const seen = new Set();
      let cursor = null;
      for (let page = 0; page < 500; page++) {
        const body = await client.json(`${B}/user_artifacts?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : '&offset=0'}`);
        for (const a of body.artifacts || []) { seen.add(a.uuid); if (a.chat_conversation_uuid) org.artifactChats.add(a.chat_conversation_uuid); }
        cursor = body.next_cursor;
        if (!cursor || !(body.artifacts || []).length) break;
      }
      org.artifactCount = seen.size;
    }),
    part('memory', async () => {
      const m = await client.json(`${B}/memory`);
      org.memory.chars = (m?.memory || '').length;
    }),
    part('memory files', async () => {
      const l = await client.read(`${B}/melange/list`, {});
      org.memory.entries = l?.data || [];
    }),
    part('skills', async () => {
      const s = await client.json(`${B}/skills/list-skills`);
      org.skills = (s?.skills || []).map((k) => ({ id: k.id, name: k.display_name || k.name || k.id, builtin: k.creator_type === 'anthropic', enabled: !!k.enabled }));
    }),
    part('Claude Code sessions', async () => {
      const headers = codeHeaders(org.uuid);
      const byId = new Map();
      const listAll = async (extra) => {
        let cursor = null;
        for (let page = 0; page < 200; page++) {
          const body = await client.json(`/v1/code/sessions?limit=100${extra}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers });
          for (const s of body.data || []) if (!byId.has(s.id)) byId.set(s.id, s);
          cursor = body.next_cursor;
          if (!cursor || !(body.data || []).length) break;
        }
      };
      for (const extra of ['', '&statuses=archived']) await listAll(extra);
      // Sessions run for you by an agent (a project's home chat and its scheduled runs) have their own list.
      try {
        let cursor = null;
        for (let page = 0; page < 50; page++) {
          const body = await client.json(`/v1/code/sessions/agent_owned?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers });
          for (const s of body?.data || []) if (s?.id && !byId.has(s.id)) byId.set(s.id, s);
          cursor = body?.next_cursor;
          if (!cursor || !(body?.data || []).length) break;
        }
      } catch (e) { if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e; }
      // The plain list leaves out sessions run by scheduled tasks and tagged sessions (Cowork, and the
      // threads of claude.ai projects). Ask for those too; a server that does not know a filter is ignored.
      // These are the filters claude.ai's own pages use (seen in its requests).
      for (const extra of ['&exclude_tags=-', '&only_trigger_sessions=true&exclude_tags=-', '&tags=cowork-remote&statuses=active&statuses=paused&statuses=failed', '&include_trigger_sessions=true']) {
        for (const status of ['', '&statuses=archived']) {
          try { await listAll(extra + status); } catch (e) {
            if (isAbort(e)) throw e;
            // Keep the sessions found so far; only a refused filter (4xx) goes unmentioned.
            const w = `Could not read every Claude Code session: ${errText(e)}`;
            if (!(e instanceof ApiError && e.status >= 400 && e.status < 500) && !org.warnings.some((x) => x.startsWith(w.slice(0, 43)))) org.warnings.push(w);
          }
        }
      }
      org.sessions = [...byId.values()].map((s) => ({
        id: s.id, sessionId: `session_${String(s.id).split('_').slice(1).join('_')}`, title: s.title || 'Untitled session',
        created_at: s.created_at, updated_at: s.updated_at || s.last_event_at, status: s.status, kind: sessionKind(s),
        parent: s.parent_session_id || s.session_context?.parent_session_id || null, raw: s,
      })).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    }),
    part('projects with threads', async () => {
      const headers = codeHeaders(org.uuid);
      const byId = new Map();
      // The list's query parameters are not documented. Try a plain request if paging is refused, and
      // treat a refusal of both as "not available": the threads are still found from the sessions.
      let base = null;
      let body = null;
      // claude.ai's own project list asks with these parameters; the shorter forms are fallbacks.
      for (const url of ['/v1/code/channels?scope=joined&include_members=true&include_archived=true&limit=200', '/v1/code/channels?limit=100', '/v1/code/channels']) {
        try { body = await client.json(url, { headers }); base = url; break; } catch (e) {
          if (isAbort(e)) throw e;
          if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
        }
      }
      for (let page = 0; body && page < 100; page++) {
        const list = Array.isArray(body) ? body : body?.data || body?.channels || body?.projects || [];
        for (const c of list) { const id = c?.id || c?.channel_id; if (id && !byId.has(id)) byId.set(id, c); }
        // Any other project the answer names (outside the list itself) is looked up later.
        for (const id of JSON.stringify(body).match(CHANNEL_IDS) || []) org.namedChannels.add(id);
        const cursor = body?.next_cursor || (body?.has_more && list.length ? list.at(-1)?.id : null);
        if (!cursor || !list.length) break;
        try { body = await client.json(`${base}${base.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}`, { headers }); } catch (e) {
          if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
          break;
        }
      }
      // Projects the joined list leaves out (such as your home chat with Claude) may be in a wider list.
      // These scopes are guesses; a refusal is ignored.
      for (const scope of ['owned', 'all', 'personal', 'home']) {
        try {
          const more = await client.json(`/v1/code/channels?scope=${scope}&include_members=true&include_archived=true&limit=200`, { headers });
          for (const c of listIn(more)) { const id = c?.id || c?.channel_id; if (id && !byId.has(id)) byId.set(id, c); }
          for (const id of JSON.stringify(more).match(CHANNEL_IDS) || []) org.namedChannels.add(id);
        } catch (e) { if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e; }
      }
      org.channels = [...byId.values()].map((c) => ({
        id: c.id || c.channel_id, name: c.name || c.title || c.display_name || 'Untitled project', created_at: c.created_at, updated_at: c.updated_at || c.last_activity_at, raw: c,
      }));
    }),
    // Claude Duet (claude.ai/duet). Its home answer names the Duet projects (and your home chat with
    // Claude); those are read with the other projects, and their Duet parts are added when exported.
    part('Claude Duet', async () => {
      const body = await client.json('/v1/code/aibo/project?timeline_limit=200&include_replies=true', { headers: duetHeaders(org.uuid) });
      org.duet = { home: body };
      for (const id of JSON.stringify(body || {}).match(CHANNEL_IDS) || []) { org.namedChannels.add(id); org.duetChannels.add(id); }
      // Duet's rooms are listed only when the project list is asked as Duet (seen in a real export:
      // the plain list left a Duet room out). Every project it names is read as a Duet project.
      for (const url of ['/v1/code/channels?scope=joined&include_members=true&include_archived=true&limit=200', '/v1/code/channels?scope=joined&include_members=true&limit=100']) {
        try {
          const list = await client.json(url, { headers: duetHeaders(org.uuid) });
          org.duet.rooms = list;
          for (const id of JSON.stringify(list || {}).match(CHANNEL_IDS) || []) { org.namedChannels.add(id); org.duetChannels.add(id); }
          break;
        } catch (e) { if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e; }
      }
    }),
    part('shared links', async () => {
      const s = await client.json(`${B}/shares`);
      org.shares = Array.isArray(s) ? s : [];
    }),
  ]);

  try { await findMoreChannels(client, org); } catch (e) { if (isAbort(e)) throw e; }
  if (org.channels.length) {
    try { await findChannelSessions(client, org); } catch (e) { if (isAbort(e)) throw e; org.warnings.push(`Could not read every project thread: ${errText(e)}`); }
  }
  await findProjectIds(client, org);
  groupThreads(org);

  const projectIds = new Set(org.projects.map((p) => p.uuid));
  for (const p of org.projects) p.chatCount = 0;
  const byProject = new Map(org.projects.map((p) => [p.uuid, p]));
  for (const c of org.chats) {
    if (c.project_uuid && !projectIds.has(c.project_uuid)) c.project_uuid = null; // project no longer listed
    if (c.project_uuid) byProject.get(c.project_uuid).chatCount++;
  }
  // Your own projects first, then shared ones; each group by name.
  org.projects.sort((a, b) => (Number(b.mine || b.chatCount > 0) - Number(a.mine || a.chatCount > 0)) || a.name.localeCompare(b.name));
}

// What started a Claude Code session: a claude.ai project (its project chat and threads), a scheduled
// task, Cowork, or a person in Claude Code.
export function sessionKind(s) {
  const origin = String(s.origin || s.config?.origin || s.session_context?.origin || '');
  const tags = (s.tags || []).map(String);
  if (s.trigger_id || s.trigger?.id || /trigger|schedul|routine/i.test(origin)) return 'scheduled';
  if (/hearth/i.test(origin) || s.created_for_hearth_channel_id || s.hearth_binding) return 'project';
  if (tags.some((t) => /^cowork/i.test(t)) || /cowork/i.test(origin)) return 'cowork';
  return 'code';
}

const CHANNEL_IDS = /\bchan_[A-Za-z0-9]{16,}\b/g;
const listIn = (body) => (Array.isArray(body) ? body : body?.data || body?.channels || body?.projects || []);

// The project list leaves out some projects, such as your home chat with Claude. Sessions name the
// project they were made for, so read any project they name that the list did not have.
async function findMoreChannels(client, org) {
  const plain = codeHeaders(org.uuid);
  const known = new Set(org.channels.map((c) => c.id));
  const found = new Set([...(org.namedChannels || [])].filter((id) => !known.has(id)));
  for (const s of org.sessions) for (const id of JSON.stringify(s.raw || {}).match(CHANNEL_IDS) || []) if (!known.has(id)) found.add(id);
  await pool([...found], 3, async (id) => {
    const headers = org.duetChannels?.has(id) ? duetHeaders(org.uuid) : plain;
    let body = null;
    for (const url of [`/v1/code/channels/${encodeURIComponent(id)}?include_ended_chat=true`, `/v1/code/channels/${encodeURIComponent(id)}`]) {
      try { body = await client.json(url, { headers }); break; } catch (e) {
        if (isAbort(e)) throw e;
        if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
      }
    }
    const c = body?.channel || body;
    if (!c || typeof c !== 'object') return;
    const name = c.name || c.content?.name || c.title || 'Untitled project';
    org.channels.push({ id, name, created_at: c.created_at, updated_at: c.updated_at || c.last_activity_at, raw: c, detail: body, unlisted: true });
  });
}

const SESSION_IDS = /\b(?:session|cse)_[A-Za-z0-9]{16,}\b/g;
const toSessionId = (id) => `session_${String(id).split('_').slice(1).join('_')}`;

// A project's chat and threads run as Claude Code sessions, and the plain session list may leave them
// out. The project's record and its timeline name them, so read those and fetch any session missing.
async function findChannelSessions(client, org) {
  const plain = codeHeaders(org.uuid);
  const known = new Set(org.sessions.map((x) => x.sessionId));
  const extra = new Map();
  await pool(org.channels, 3, async (ch) => {
    const headers = org.duetChannels?.has(ch.id) ? duetHeaders(org.uuid) : plain;
    const read = async (url) => { try { return await client.json(url, { headers }); } catch (e) { if (isAbort(e)) throw e; return null; } };
    const detail = ch.detail || await read(`/v1/code/channels/${encodeURIComponent(ch.id)}?include_ended_chat=true`) || await read(`/v1/code/channels/${encodeURIComponent(ch.id)}`);
    const timeline = await read(`/v1/code/channels/${encodeURIComponent(ch.id)}/timeline?limit=200`);
    ch.detail = detail;
    const rootIds = new Set((JSON.stringify(detail || ch.raw).match(SESSION_IDS) || []).map(toSessionId));
    const allIds = new Set([...rootIds, ...(JSON.stringify(timeline || {}).match(SESSION_IDS) || []).map(toSessionId)]);
    ch.rootSessionIds = rootIds;
    for (const sid of allIds) {
      const s = org.sessions.find((x) => x.sessionId === sid);
      if (s) { s.channel = ch.id; s.channelName = ch.name; s.kind = 'project'; continue; }
      if (known.has(sid) || extra.has(sid)) continue;
      extra.set(sid, { sid, ch });
    }
  });
  await pool([...extra.values()], 3, async ({ sid, ch }) => {
    try {
      const got = await client.json(`/v1/code/sessions/${sid}`, { headers: org.duetChannels?.has(ch.id) ? duetHeaders(org.uuid) : plain });
      const r = got?.response_shape || got?.session || got || {};
      const id = r.id && String(r.id).startsWith('cse_') ? r.id : `cse_${sid.slice('session_'.length)}`;
      org.sessions.push({
        id, sessionId: sid, title: r.title || 'Untitled session', created_at: r.created_at, updated_at: r.updated_at || r.last_event_at,
        status: r.session_status || r.status, kind: 'project', parent: r.parent_session_id || null, channel: ch.id, channelName: ch.name, raw: r,
      });
    } catch (e) { if (isAbort(e)) throw e; }
  });
  org.sessions.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

// A project session's first events name its project (chan_...). Read them for the sessions that start
// a project chat, so their threads can be put under the right project with its name.
async function findProjectIds(client, org) {
  const roots = org.sessions.filter((s) => s.kind === 'project' && !s.parent && !s.channel && !/"chan_/.test(JSON.stringify(s.raw || {})));
  if (!roots.length) return;
  const headers = codeHeaders(org.uuid);
  await pool(roots, 3, async (s) => {
    try {
      const body = await client.json(`/v1/code/sessions/${s.id}/events?limit=20&sort_order=asc`, { headers });
      const ids = projectIdsIn(body.data || []);
      if (ids) { s.channel = ids.channel; s.channelName = ids.channelName; }
    } catch (e) { if (isAbort(e)) throw e; }
  });
}

// Sorts project sessions into their projects. A thread names the session that started it (the
// project's own chat session) as its parent; a project id in the listing is used when present.
export function groupThreads(org) {
  const sessions = org.sessions.filter((s) => s.kind === 'project');
  const bySessionId = new Map(org.sessions.map((s) => [s.sessionId, s]));
  const channelIn = (s) => s.channel || s.raw?.created_for_hearth_channel_id || (JSON.stringify(s.raw || {}).match(/"(chan_[A-Za-z0-9_-]+)"/) || [])[1] || null;
  const groups = new Map();
  for (const ch of org.channels || []) groups.set(ch.id, { id: ch.id, name: ch.name, channel: ch, root: null, threads: [] });
  for (const s of sessions) {
    let root = s;
    for (let i = 0; i < 8 && root.parent && bySessionId.get(root.parent)?.kind === 'project'; i++) root = bySessionId.get(root.parent);
    const key = channelIn(s) || channelIn(root) || root.parent || root.sessionId;
    const listed = (org.channels || []).find((c) => c.id === key);
    if (listed?.rootSessionIds?.size && !s.parent && !listed.rootSessionIds.has(s.sessionId)) s.parent = [...listed.rootSessionIds][0];
    if (!groups.has(key)) groups.set(key, { id: key, name: root.channelName || '', channel: null, root: null, threads: [] });
    const g = groups.get(key);
    if (s === root && !s.parent && !g.root) g.root = s;
    else g.threads.push(s);
    s.group = key;
  }
  for (const g of groups.values()) {
    if (!g.name) g.name = g.root?.title || 'Project';
    g.sessions = [g.root, ...g.threads].filter(Boolean);
  }
  org.threadGroups = [...groups.values()].filter((g) => g.sessions.length || g.channel)
    .sort((a, b) => String(b.sessions[0]?.updated_at || b.channel?.updated_at || '').localeCompare(String(a.sessions[0]?.updated_at || a.channel?.updated_at || '')));
}

// Phase 1b: list the files stored with each chat (uploads and files Claude made) to size the export.
// The lists are kept on the chat so the export does not have to ask again.
export async function sizeChats(client, org, onProgress = () => {}) {
  const B = orgBase(org.uuid);
  const todo = org.chats.filter((c) => c.wiggle === undefined);
  org.sizing.total = org.chats.length;
  org.sizing.done = org.chats.length - todo.length;
  org.sizing.state = 'running';
  onProgress(org);
  try {
    await pool(todo, 4, async (c) => {
      try {
        c.wiggle = await listChatFiles(client, B, c.uuid);
        c.fileCount = c.wiggle.length;
        c.fileBytes = c.wiggle.reduce((n, f) => n + (f.size || 0), 0);
        org.sizing.files += c.fileCount;
        org.sizing.bytes += c.fileBytes;
      } catch (e) {
        if (isAbort(e)) throw e;
        c.wiggle = undefined; // the export will try again
      }
      org.sizing.done++;
      onProgress(org, c);
    }, () => client.signal?.aborted);
    org.sizing.state = 'done';
  } catch (e) {
    org.sizing.state = isAbort(e) ? 'idle' : 'failed';
    if (!isAbort(e)) throw e;
  } finally {
    onProgress(org);
  }
}

// Files in a chat's sandbox. Chats that never used it answer 404: that means "none".
export async function listChatFiles(client, B, chatUuid) {
  try {
    const r = await client.json(`${B}/conversations/${chatUuid}/wiggle/list-files?prefix=`);
    // The listing can include the sandbox's folders themselves; those are not files.
    const isFolder = (f) => String(f.path).endsWith('/') || f.content_type === 'application/x-directory';
    if (Array.isArray(r?.files_metadata)) return r.files_metadata.filter((f) => f?.path && !isFolder(f));
    return (r?.files || []).filter((p) => p && !String(p).endsWith('/')).map((path) => ({ path, size: 0 }));
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return [];
    throw e;
  }
}
