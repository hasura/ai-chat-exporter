// Phase 1: find out what the account holds, without downloading any of it yet.
import { orgBase, codeHeaders, pageAll, ApiError } from './api.js';
import { pool, sanitize, shortId, errText } from './util.js';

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
      skills: [], sessions: [], shares: [], warnings: [], sizing: { done: 0, total: 0, state: 'idle', bytes: 0, files: 0 },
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
      const chats = await pageAll(client, (limit, offset) => `${B}/chat_conversations_v2?limit=${limit}&offset=${offset}`, (b) => (Array.isArray(b) ? b : b?.data));
      org.chats = chats.map((c) => ({
        uuid: c.uuid, name: c.name || '', created_at: c.created_at, updated_at: c.updated_at, model: c.model,
        is_starred: !!c.is_starred, platform: c.platform, project_uuid: c.project_uuid || c.project?.uuid || null,
        wiggle: undefined, fileBytes: null, fileCount: null,
      })).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    }),
    part('projects', async () => {
      const projects = await pageAll(client, (limit, offset) => `${B}/projects?include_harmony_projects=true&limit=${limit}&offset=${offset}`, (b) => (Array.isArray(b) ? b : b?.data));
      org.projects = projects.map((p) => ({
        uuid: p.uuid, name: p.name || 'Untitled project', description: p.description || '', is_private: !!p.is_private,
        mine: !p.creator?.uuid || p.creator.uuid === account.uuid, creatorName: p.creator?.full_name || '',
        archived: !!p.archived_at, created_at: p.created_at, updated_at: p.updated_at, docs_count: null, files_count: null,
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
      for (const extra of ['', '&statuses=archived']) {
        let cursor = null;
        for (let page = 0; page < 200; page++) {
          const body = await client.json(`/v1/code/sessions?limit=100${extra}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers });
          for (const s of body.data || []) byId.set(s.id, s);
          cursor = body.next_cursor;
          if (!cursor || !(body.data || []).length) break;
        }
      }
      org.sessions = [...byId.values()].map((s) => ({
        id: s.id, sessionId: `session_${String(s.id).split('_').slice(1).join('_')}`, title: s.title || 'Untitled session',
        created_at: s.created_at, updated_at: s.updated_at || s.last_event_at, status: s.status, raw: s,
      })).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    }),
    part('shared links', async () => {
      const s = await client.json(`${B}/shares`);
      org.shares = Array.isArray(s) ? s : [];
    }),
  ]);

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
