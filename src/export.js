// Phase 3: download what was ticked and write it into the zip.
import { CHAT_QUERY, orgBase, codeHeaders, duetHeaders, triggerHeaders, ApiError, OutsideSiteError } from './api.js';
import { pool, sanitize, sanitizePath, shortId, isoDay, toDate, json, errText } from './util.js';
import { NAME } from './brand.js';
import { chatToMarkdown, artifactExt, attachmentFileName, hasArtifactCalls, artifactsFromToolCalls, widgetsOf, sessionToMarkdown, threadToMarkdown, timelineToMarkdown, branchCount } from './render.js';
import { listChatFiles } from './scan.js';

const BIG = 8 * 1024 * 1024; // files above this are streamed into the zip instead of buffered
const isAbort = (e) => e?.name === 'AbortError';
const skippable = (e) => e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 405);

export class Exporter {
  constructor({ client, scan, selection, zip, onProgress = () => {}, version = '' }) {
    Object.assign(this, { client, scan, selection, zip, onProgress, version });
    this.failed = [];
    this.skipped = []; // optional parts claude.ai declined (4xx), kept so a later fix can see why
    this.done = 0;
    this.total = 0;
    this.current = '';
    this.index = [];
    this.counts = { chats: 0, messages: 0, attachments: 0, chatFiles: 0, artifacts: 0, artifactVersions: 0, projects: 0, projectDocs: 0, projectFiles: 0, memoryFiles: 0, skills: 0, sessions: 0, threads: 0, projectsWithThreads: 0, duetProjects: 0, libraryItems: 0, sharedLinks: 0 };
    this.dirs = new Set();
    this.lane = Promise.resolve();
    this.authFailures = 0;
  }

  emit(current) {
    if (current) this.current = current;
    this.onProgress({ done: this.done, total: this.total, bytes: this.zip.size, files: this.zip.count, failed: this.failed.length, current: this.current });
  }

  step() { this.done++; this.emit(); }

  fail(org, item, what, err, note) {
    if (isAbort(err)) throw err;
    if (err instanceof ApiError && err.status === 401) {
      if (++this.authFailures >= 5) throw new Error('claude.ai stopped accepting requests (signed out?). The export was stopped.');
    }
    this.failed.push({ organization: org?.name || '', item, what, error: note ? `${note}, ${errText(err)}` : errText(err) });
    this.emit();
  }

  uniqueDir(dir) {
    let d = dir;
    for (let i = 2; this.dirs.has(d.toLowerCase()); i++) d = `${dir} (${i})`;
    this.dirs.add(d.toLowerCase());
    return d;
  }

  // One large download at a time, so a stream never waits behind another with its connection open.
  big(fn) {
    const run = this.lane.then(fn);
    this.lane = run.catch(() => {});
    return run;
  }

  // Fetches the first URL that works and stores it. Returns the name used in the zip.
  async download(name, urls, size, date) {
    let lastErr;
    for (const url of urls.filter(Boolean)) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const stream = this.zip.sink.seekable;
          if (stream && size > BIG) {
            return await this.big(async () => {
              const res = await this.client.fetch(url);
              return this.zip.addStream(name, res.body, { date, onChunk: () => this.emit() });
            });
          }
          const res = await this.client.fetch(url);
          if (stream && Number(res.headers.get('content-length')) > BIG) {
            return await this.big(() => this.zip.addStream(name, res.body, { date, onChunk: () => this.emit() }));
          }
          return await this.zip.add(name, new Uint8Array(await res.arrayBuffer()), { date });
        } catch (e) {
          if (isAbort(e)) throw e;
          lastErr = e;
          if (e instanceof ApiError || e instanceof OutsideSiteError) break; // answered, or refused: try the next URL, not the same one
        }
      }
    }
    throw lastErr || new Error('no download address');
  }

  async run() {
    const { scan, selection } = this;
    for (const org of scan.orgs) {
      const s = selection.orgs[org.uuid];
      if (!s) continue;
      this.total += s.chats.size + s.projectKnowledge.size + s.sessions.size + (s.channels?.size || 0) + (s.memory ? 1 : 0) + (s.skills ? 1 : 0) + (s.shares ? 1 : 0) + (s.settings ? 1 : 0) + (s.duet ? 1 : 0);
    }
    this.total += 1;
    this.emit('Starting');

    let wantAccount = false;
    for (const org of scan.orgs) {
      const s = selection.orgs[org.uuid];
      if (!s) continue;
      if (s.settings) wantAccount = true;
      await this.exportOrg(org, s);
    }
    if (wantAccount) {
      for (const [file, url] of [['account/account.json', '/api/account'], ['account/profile.json', '/api/account_profile']]) {
        try { await this.zip.add(file, json(await this.client.json(url))); } catch (e) { if (!skippable(e)) this.fail(null, file, 'account', e); }
      }
    }

    this.emit('Writing the index');
    await this.zip.add('index.md', this.indexMarkdown());
    await this.zip.add('README.md', README);
    const manifest = this.manifest();
    await this.zip.add('manifest.json', json(manifest));
    this.step();
    return manifest;
  }

  manifest() {
    const { scan, selection } = this;
    return {
      tool: NAME,
      version: this.version,
      exported_at: new Date().toISOString(),
      account: scan.account,
      organizations: scan.orgs.filter((o) => selection.orgs[o.uuid]).map((o) => {
        const s = selection.orgs[o.uuid];
        return {
          uuid: o.uuid, name: o.name, folder: o.dir,
          selected: {
            chats: s.chats.size, chats_available: o.chats.length, chat_files: s.chatFiles, artifacts: s.artifacts,
            project_knowledge: s.projectKnowledge.size, projects_available: o.projects.length,
            claude_code_sessions: o.sessions.filter((x) => x.kind !== 'project' && s.sessions.has(x.id)).length,
            project_threads: o.sessions.filter((x) => x.kind === 'project' && s.sessions.has(x.id)).length, projects_with_threads: s.channels?.size || 0,
            duet: !!s.duet, memory: s.memory, skills: s.skills, builtin_skill_files: s.builtinSkills, shared_links: s.shares, settings: s.settings,
          },
        };
      }),
      counts: this.counts,
      zip_entries: this.zip.count + 1,
      failed: this.failed,
      not_available: this.skipped,
    };
  }

  indexMarkdown() {
    const out = ['# Claude export', '', `Exported ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC for ${this.scan.account.email || this.scan.account.name}.`, ''];
    const groups = new Map();
    for (const e of this.index) {
      const key = `${e.org}${e.project ? ` / ${e.project}` : ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    for (const [key, items] of groups) {
      out.push(`## ${key}`, '');
      items.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      for (const e of items) out.push(`- ${isoDay(e.updated_at)} [${String(e.name).replace(/[[\]]/g, ' ')}](<${e.path}>)${e.kind ? ` (${e.kind})` : ''}`);
      out.push('');
    }
    if (this.failed.length) out.push(`## Not exported`, '', `${this.failed.length} item(s) could not be downloaded. See \`manifest.json\` (\`failed\`).`, '');
    return out.join('\n');
  }

  async exportOrg(org, s) {
    const B = orgBase(org.uuid);
    const root = org.dir;
    const projects = new Map(org.projects.map((p) => [p.uuid, { ...p, dir: `${root}/projects/${sanitize(p.name, 60)} [${shortId(p.uuid)}]` }]));

    const chats = org.chats.filter((c) => s.chats.has(c.uuid));
    await pool(chats, 3, (c) => this.exportChat(org, s, c, projects.get(c.project_uuid)), () => this.client.signal?.aborted);

    for (const p of projects.values()) {
      if (!s.projectKnowledge.has(p.uuid)) continue;
      await this.exportProject(org, B, p);
      this.step();
    }
    if (s.memory) { await this.exportMemory(org, B, root); this.step(); }
    if (s.skills) { await this.exportSkills(org, B, root, s.builtinSkills); this.step(); }
    const groups = new Map((org.threadGroups || []).map((g) => [g.id, { ...g, dir: `${root}/projects-with-threads/${sanitize(g.name, 60)} [${shortId(g.id)}]` }]));
    for (const g of groups.values()) {
      if (!g.channel || !s.channels?.has(g.channel.id)) continue;
      await this.exportChannel(org, g);
      this.step();
    }
    for (const sess of org.sessions) {
      if (!s.sessions.has(sess.id)) continue;
      const g = sess.kind === 'project' ? groups.get(sess.group) : null;
      if (g) await this.exportSession(org, root, sess, g);
      else await this.exportSession(org, root, sess);
      this.step();
    }
    if (s.duet) { await this.exportDuet(org, root); this.step(); }
    if (s.shares) { await this.exportShares(org, B, root); this.step(); }
    if (s.settings) { await this.exportSettings(org, B, root); this.step(); }
  }

  async exportChat(org, s, c, project) {
    const B = orgBase(org.uuid);
    const label = c.name || 'Untitled chat';
    this.emit(label);
    let chat;
    try {
      chat = await this.client.json(`${B}/chat_conversations/${c.uuid}?${CHAT_QUERY}`);
    } catch (e) {
      this.fail(org, label, 'conversation', e);
      this.step();
      return;
    }
    const parent = project ? `${project.dir}/chats` : `${org.dir}/chats`;
    const dir = this.uniqueDir(`${parent}/${isoDay(c.created_at)} ${sanitize(label, 60)} [${shortId(c.uuid)}]`);
    const rel = (full) => full.slice(dir.length + 1);
    const date = toDate(c.updated_at || c.created_at);
    const links = { files: new Map(), attachments: new Map(), artifacts: new Map(), widgets: new Map() };
    const msgs = chat.chat_messages || [];

    for (const m of msgs) {
      for (const a of m.attachments || []) {
        if (typeof a.extracted_content !== 'string') continue;
        const name = await this.zip.add(`${dir}/attachments/${sanitize(attachmentFileName(a), 100)}`, a.extracted_content, { date: toDate(a.created_at || m.created_at) });
        if (a.id) links.attachments.set(a.id, rel(name));
        this.counts.attachments++;
      }
    }

    if (s.chatFiles) await this.exportChatFiles(org, B, c, msgs, dir, rel, links, label);
    if (s.artifacts && (org.artifactChats.has(c.uuid) || hasArtifactCalls(chat))) await this.exportArtifacts(org, B, c, chat, dir, rel, links, label);

    for (const w of widgetsOf(chat)) {
      const name = await this.zip.add(`${dir}/widgets/${sanitize(w.title, 80)}.html`, w.code, { date: toDate(w.created_at) });
      if (w.id) links.widgets.set(w.id, rel(name));
    }

    await this.zip.add(`${dir}/conversation.json`, json(chat), { date });
    await this.zip.add(`${dir}/conversation.md`, chatToMarkdown(chat, links, { projectName: project?.name }), { date });
    this.counts.chats++;
    this.counts.messages += msgs.length;
    this.index.push({ org: org.name, project: project?.name, name: label, updated_at: c.updated_at || c.created_at, path: `${dir}/conversation.md`, kind: branchCount(chat) > 1 ? 'has branches' : '' });
    this.step();
  }

  async exportChatFiles(org, B, c, msgs, dir, rel, links, label) {
    let wiggle = c.wiggle;
    if (wiggle === undefined) {
      try { wiggle = await listChatFiles(this.client, B, c.uuid); } catch (e) { this.fail(org, label, 'list of chat files', e); wiggle = []; }
    }
    const jobs = [];
    const byPath = new Map();
    const byNameSize = new Map();
    for (const f of wiggle) {
      const relPath = f.path.replace(/^\/?mnt\/user-data\//, '').replace(/^\/+/, '');
      const job = {
        name: `${dir}/files/${sanitizePath(relPath)}`, what: f.path, size: f.size || 0, date: toDate(f.created_at || c.updated_at),
        urls: [`${B}/conversations/${c.uuid}/wiggle/download-file?path=${encodeURIComponent(f.path)}`], uuids: [],
      };
      jobs.push(job);
      byPath.set(f.path, job);
      const base = f.path.split('/').pop();
      for (const n of new Set([base, f.custom_metadata?.filename].filter(Boolean))) byNameSize.set(`${n}|${f.size}`, job);
    }
    // Files attached to messages. Most are also in the chat's sandbox (same name and size): keep one copy.
    const seen = new Set();
    for (const m of msgs) {
      for (const f of m.files || []) {
        if (!f.file_uuid || seen.has(f.file_uuid)) continue;
        seen.add(f.file_uuid);
        const twin = (f.path && byPath.get(f.path)) || byNameSize.get(`${f.file_name}|${f.size_bytes}`);
        if (twin) { twin.uuids.push(f.file_uuid); continue; }
        const fileName = sanitize(f.file_name || f.file_uuid, 100);
        if (f.file_kind === 'blob') {
          // Older uploads are no longer in the chat's sandbox, but the file store still serves them by id.
          const urls = [];
          if (f.path) urls.push(`${B}/conversations/${c.uuid}/wiggle/download-file?path=${encodeURIComponent(f.path)}`);
          urls.push(`${B}/files/${f.file_uuid}/contents`);
          jobs.push({ name: `${dir}/files/uploads/${fileName}`, what: f.path || fileName, size: f.size_bytes || 0, date: toDate(f.created_at || m.created_at), urls, uuids: [f.file_uuid] });
        } else {
          jobs.push({
            name: `${dir}/files/uploads/${fileName}`, what: fileName, size: f.size_bytes || 0, date: toDate(f.created_at || m.created_at), uuids: [f.file_uuid],
            urls: [`${B}/files/${f.file_uuid}/contents`, f.document_asset?.url, f.preview_url],
          });
        }
      }
    }
    await pool(jobs, 3, async (job) => {
      try {
        const name = await this.download(job.name, job.urls, job.size, job.date);
        for (const u of job.uuids) links.files.set(u, rel(name));
        this.counts.chatFiles++;
        this.emit();
      } catch (e) {
        // Every address for the file answered "not found": claude.ai has the chat but does not serve the file.
        this.fail(org, label, `file ${job.what}`, e, e instanceof ApiError && e.status === 404 ? 'not found on claude.ai' : '');
      }
    }, () => this.client.signal?.aborted);
  }

  async exportArtifacts(org, B, c, chat, dir, rel, links, label) {
    let versions = [];
    try {
      versions = (await this.client.json(`${B}/artifacts/${c.uuid}/versions`)).artifact_versions || [];
    } catch (e) {
      if (!skippable(e)) this.fail(org, label, 'artifact history (rebuilt from the conversation instead)', e);
    }
    const groups = new Map();
    const text = (v) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v, null, 2));
    if (versions.length) {
      for (const v of versions) {
        const key = v.artifact_identifier || v.artifact_uuid;
        if (!groups.has(key)) groups.set(key, []);
        const { result_state, ...meta } = v;
        groups.get(key).push({ content: text(result_state), type: v.artifact_type, language: v.code_language, title: v.title, created_at: v.created_at, meta });
      }
    } else {
      for (const a of artifactsFromToolCalls(chat)) {
        groups.set(a.id, a.versions.map((v) => ({
          content: v.content, type: a.type, language: a.language, title: a.title, created_at: v.created_at,
          meta: { artifact_identifier: a.id, message_uuid: v.message_uuid, created_at: v.created_at, source: 'rebuilt from the conversation' },
        })));
      }
    }
    const listing = [];
    for (const [key, list] of groups) {
      list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      const latest = list.at(-1);
      const type = latest.type || list.find((v) => v.type)?.type;
      const language = latest.language || list.find((v) => v.language)?.language;
      const ext = artifactExt(type, language);
      const title = sanitize(latest.title || key || 'artifact', 80);
      const latestName = await this.zip.add(`${dir}/artifacts/${title}.${ext}`, latest.content, { date: toDate(latest.created_at) });
      links.artifacts.set(key, rel(latestName));
      const entry = { identifier: key, title: latest.title, type, language, file: rel(latestName), versions: [] };
      if (list.length > 1) {
        const vdir = this.uniqueDir(`${dir}/artifacts/versions/${title}`);
        const pad = String(list.length).length < 2 ? 2 : String(list.length).length;
        for (let i = 0; i < list.length; i++) {
          const v = list[i];
          const name = await this.zip.add(`${vdir}/v${String(i + 1).padStart(pad, '0')}.${artifactExt(v.type || type, v.language || language)}`, v.content, { date: toDate(v.created_at) });
          entry.versions.push({ ...v.meta, file: rel(name) });
        }
      } else {
        entry.versions.push({ ...latest.meta, file: rel(latestName) });
      }
      this.counts.artifacts++;
      this.counts.artifactVersions += list.length;
      listing.push(entry);
    }
    if (listing.length) await this.zip.add(`${dir}/artifacts/artifacts.json`, json(listing));
  }

  async exportProject(org, B, p) {
    this.emit(`Project: ${p.name}`);
    const dir = p.dir;
    const get = async (what, url, optional = true) => {
      try { return await this.client.json(url); } catch (e) { if (!(optional && skippable(e))) this.fail(org, `Project: ${p.name}`, what, e); return null; }
    };
    const detail = await get('project details', `${B}/projects/${p.uuid}`, false);
    if (detail) {
      await this.zip.add(`${dir}/project.json`, json(detail), { date: toDate(detail.updated_at) });
      if (detail.prompt_template) await this.zip.add(`${dir}/instructions.md`, detail.prompt_template, { date: toDate(detail.updated_at) });
    }
    const docs = await get('knowledge documents', `${B}/projects/${p.uuid}/docs`, false);
    for (const d of Array.isArray(docs) ? docs : []) {
      await this.zip.add(`${dir}/knowledge/${sanitize(attachmentFileName(d), 100)}`, d.content ?? '', { date: toDate(d.created_at) });
      this.counts.projectDocs++;
    }
    const files = await get('knowledge files', `${B}/projects/${p.uuid}/files`);
    await pool(Array.isArray(files) ? files : [], 3, async (f) => {
      const name = sanitize(f.file_name || f.file_uuid, 100);
      try {
        await this.download(`${dir}/knowledge/files/${name}`, [`${B}/files/${f.file_uuid}/contents`, f.document_asset?.url, f.preview_url], f.size_bytes || 0, toDate(f.created_at));
        this.counts.projectFiles++;
      } catch (e) { this.fail(org, `Project: ${p.name}`, `file ${name}`, e); }
    }, () => this.client.signal?.aborted);
    if (Array.isArray(files) && files.length) await this.zip.add(`${dir}/knowledge/files.json`, json(files));
    const memory = await get('project memory', `${B}/memory?project_uuid=${p.uuid}`);
    if (memory?.memory) await this.zip.add(`${dir}/memory.md`, memory.memory, { date: toDate(memory.updated_at) });
    const syncs = await get('synced sources', `${B}/projects/${p.uuid}/syncs`);
    if (Array.isArray(syncs) && syncs.length) await this.zip.add(`${dir}/synced-sources.json`, json(syncs));
    this.counts.projects++;
  }

  async exportMemory(org, B, root) {
    this.emit('Memory');
    try {
      const m = await this.client.json(`${B}/memory`);
      if (m?.memory) await this.zip.add(`${root}/memory/memory.md`, m.memory, { date: toDate(m.updated_at) });
      if (m && (m.memory || m.controls)) await this.zip.add(`${root}/memory/memory.json`, json(m));
    } catch (e) { if (!skippable(e)) this.fail(org, 'Memory', 'memory', e); }
    let list = null;
    try { list = await this.client.read(`${B}/melange/list`, {}); } catch (e) { if (!skippable(e)) this.fail(org, 'Memory', 'memory files', e); }
    const entries = list?.data || [];
    if (!entries.length) return;
    await this.zip.add(`${root}/memory/files/index.json`, json(list));
    await pool(entries, 3, async (it) => {
      try {
        const r = await this.client.read(`${B}/melange/read`, { path: it.path });
        const body = typeof r?.content === 'string' ? r.content : json(r);
        await this.zip.add(`${root}/memory/files/${sanitizePath(it.path)}`, body, { date: toDate(it.updated_at) });
        this.counts.memoryFiles++;
      } catch (e) { this.fail(org, 'Memory', `memory file ${it.display_name || it.path}`, e); }
    }, () => this.client.signal?.aborted);
  }

  async exportSkills(org, B, root, includeBuiltin) {
    this.emit('Skills');
    let list;
    try { list = await this.client.json(`${B}/skills/list-skills`); } catch (e) { if (!skippable(e)) this.fail(org, 'Skills', 'skills', e); return; }
    const skills = list?.skills || [];
    if (!skills.length) return;
    await this.zip.add(`${root}/skills/skills.json`, json(list));
    const wanted = skills.filter((k) => includeBuiltin || k.creator_type !== 'anthropic');
    await pool(wanted, 2, async (k) => {
      const name = sanitize(k.display_name || k.name || k.id, 80);
      try {
        const bytes = await this.client.bytes(`${B}/skills/download-dot-skill-file?skill_id=${encodeURIComponent(k.id)}&include_blocked=true`);
        await this.zip.add(`${root}/skills/${name}.skill`, bytes, { date: toDate(k.updated_at), compress: false });
        this.counts.skills++;
      } catch (e) { this.fail(org, 'Skills', `skill ${name}`, e); }
    }, () => this.client.signal?.aborted);
  }

  async exportSession(org, root, sess, group = null) {
    this.emit(`${group ? 'Project' : 'Claude Code'}: ${sess.title}`);
    const headers = codeHeaders(org.uuid);
    const isRoot = group && group.root === sess;
    const folder = group
      ? (isRoot ? `${group.dir}/project-chat` : `${group.dir}/threads/${isoDay(sess.created_at)} ${sanitize(sess.title, 60)} [${shortId(sess.id)}]`)
      : `${root}/claude-code-sessions/${isoDay(sess.created_at)} ${sanitize(sess.title, 60)} [${shortId(sess.id)}]`;
    const dir = this.uniqueDir(folder);
    const date = toDate(sess.updated_at || sess.created_at);
    let detail = null;
    try { detail = await this.client.json(`/v1/sessions/${sess.sessionId}`, { headers }); } catch (e) { if (!skippable(e)) this.fail(org, `Claude Code: ${sess.title}`, 'session details', e); }
    await this.zip.add(`${dir}/session.json`, json({ ...(detail || {}), listing: sess.raw }), { date });
    const events = [];
    try {
      let cursor = null;
      for (let page = 0; page < 5000; page++) {
        const body = await this.client.json(`/v1/code/sessions/${sess.id}/events?limit=1000&sort_order=asc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers });
        const data = body.data || [];
        events.push(...data);
        cursor = body.next_cursor;
        if (!cursor || !data.length) break;
        this.emit();
      }
    } catch (e) { this.fail(org, `Claude Code: ${sess.title}`, `event log (stopped after ${events.length} events)`, e); }
    await this.zip.add(`${dir}/events.jsonl`, events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''), { date });
    await this.zip.add(`${dir}/transcript.md`, sessionToMarkdown({ ...sess.raw, ...(detail || {}) }, events), { date });
    if (group) {
      const kind = isRoot ? 'Project chat' : 'Thread';
      await this.zip.add(`${dir}/thread.md`, threadToMarkdown({ ...sess.raw, ...(detail || {}), title: isRoot ? `${group.name}: project chat` : sess.title }, events, { kind, project: group.name }), { date });
      this.index.push({ org: org.name, project: `Project: ${group.name}`, name: isRoot ? 'Project chat' : sess.title, updated_at: sess.updated_at || sess.created_at, path: `${dir}/thread.md` });
      this.counts.threads++;
      return;
    }
    const label = { scheduled: 'scheduled task run', cowork: 'Cowork' }[sess.kind] || '';
    this.index.push({ org: org.name, project: 'Claude Code sessions', name: sess.title, updated_at: sess.updated_at || sess.created_at, path: `${dir}/transcript.md`, kind: label });
    this.counts.sessions++;
  }

  // A claude.ai project with threads: its record, its memory, and its message lists where claude.ai
  // serves them. Each answer is saved as it comes; one that is not available is skipped.
  async exportChannel(org, g) {
    this.emit(`Project: ${g.name}`);
    const headers = org.duetChannels?.has(g.channel.id) ? duetHeaders(org.uuid) : codeHeaders(org.uuid);
    const id = encodeURIComponent(g.channel.id);
    await this.zip.add(`${g.dir}/project.json`, json(g.channel.raw), { date: toDate(g.channel.updated_at) });
    const B = `/v1/code/channels/${id}`;
    // The agent that answers in the project; its record names the project's memory store.
    const rawAgentId = g.channel.raw?.agent_id || g.channel.detail?.channel?.agent_id;
    if (rawAgentId && !g.channel.agentRecord) {
      try { const a = await this.client.json(`/v1/code/agents/${encodeURIComponent(rawAgentId)}`, { headers }); g.channel.agentRecord = a?.agent || a; } catch (e) { if (isAbort(e)) throw e; }
    }
    // Each item lists the requests to try in turn; the first that answers is saved. The project memory
    // requests are a best guess (claude.ai's pages do not show one): when none answers it is listed under
    // not_available in manifest.json.
    const items = [
      ['project-details.json', [`${B}?include_ended_chat=true`, B]],
      ['project-config.json', [`${B}/config`]],
      ['artifacts.json', [`${B}/artifacts?limit=50`]],
      ['attachments.json', [`${B}/attachments?limit=200`]],
      ['pull-requests.json', [`${B}/pull_requests?limit=50`]],
      ['moved-chats.json', [`/v1/code/project-conversions?channel_id=${id}&limit=100`]],
    ];
    const save = async (file, data) => this.zip.add(`${g.dir}/${file}`, json(data));
    const skip = (file, e, last) => {
      if (isAbort(e)) throw e;
      if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) { this.fail(org, `Project: ${g.name}`, file, e); return true; }
      if (last && file === 'project-memory.json') this.skipped.push({ organization: org.name, item: `Project memory: ${g.name}`, error: errText(e) });
      return false;
    };
    let detail = null;
    for (const [file, urls] of items) {
      for (const [i, url] of urls.entries()) {
        try {
          const body = await this.client.json(url, { headers });
          if (file === 'project-details.json') detail = body;
          await save(file, body);
          break;
        } catch (e) { if (skip(file, e, i === urls.length - 1)) break; }
      }
    }
    await this.exportChannelMemory(org, g, headers);
    // Who is in the project and the agent that answers in it, when the project's record names them.
    const ch = detail?.channel || g.channel.detail?.channel || {};
    const raw = g.channel.raw || {};
    // The project's record can hold an empty member list while the project list holds the full one.
    const members = [ch.members, raw.members, raw.memberships].find((x) => Array.isArray(x) && x.length);
    if (members) await save('memberships.json', { members, membership: ch.membership || raw.membership || null, guests: ch.guests || raw.guests || [], groups: ch.groups || raw.groups || [] });
    const agentId = ch.agent_id || raw.agent_id || ch.agent?.agent_id || raw.agent?.agent_id;
    let agent = [ch.agent, raw.agent].find((x) => x && typeof x === 'object') || g.channel.agentRecord || null;
    if (agentId && !agent) {
      try { agent = await this.client.json(`/v1/code/agents/${encodeURIComponent(agentId)}`, { headers }); } catch (e) { if (isAbort(e)) throw e; }
    }
    if (agent || agentId) await save('agent.json', agent || { agent_id: agentId, note: 'claude.ai did not return the agent itself; this is the id the project names' });
    // The project's files, listed the way claude.ai's project page lists them (names and sizes only).
    // The list answers one folder at a time, so its folders are listed too (a few levels deep).
    try {
      const listFolder = (path) => this.client.json(`${B}/files:list`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(path ? { path } : {}) });
      const entries = [];
      const seenPaths = new Set();
      const walk = async (path, depth) => {
        const body = await listFolder(path);
        for (const f of listIn(body, ['entries', 'files', 'data'])) {
          const fp = f?.path;
          if (!fp || seenPaths.has(fp)) continue;
          seenPaths.add(fp);
          entries.push(f);
          if (f.is_directory && depth < 4) {
            try { await walk(fp, depth + 1); } catch (e) { if (isAbort(e) || !(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e; }
          }
        }
      };
      await walk('', 0);
      await save('project-files.json', { entries });
    } catch (e) {
      if (isAbort(e)) throw e;
      if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) this.fail(org, `Project: ${g.name}`, 'project-files.json', e);
    }
    // The timeline holds the project chat's messages and the start of each thread, as claude.ai shows them.
    const pages = [];
    try {
      const seen = new Set();
      let cursor = null;
      for (let page = 0; page < 500; page++) {
        const body = await this.client.json(`${B}/timeline?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers });
        pages.push(body);
        cursor = body?.next_cursor || body?.cursor?.next || null;
        if (!cursor || seen.has(cursor)) break;
        seen.add(cursor);
        this.emit();
      }
    } catch (e) { if (!pages.length) skip('timeline.json', e); else this.fail(org, `Project: ${g.name}`, `timeline (stopped after ${pages.length} pages)`, e); }
    if (pages.length) {
      await save('timeline.json', pages.length === 1 ? pages[0] : pages);
      await this.zip.add(`${g.dir}/project-chat.md`, timelineToMarkdown(g.name, pages));
      this.index.push({ org: org.name, project: `Project: ${g.name}`, name: 'Project chat (timeline)', updated_at: g.channel.updated_at || '', path: `${g.dir}/project-chat.md` });
    }
    await this.exportChannelDuet(org, g, pages);
    this.counts.projectsWithThreads++;
  }

  // What claude.ai/duet shows for a project, from the requests its own pages make: the project as Duet
  // sees it, its tasks and decisions, its files, the timeline with replies, each thread's messages and
  // the routines bound to its chat. A project Duet does not know answers 4xx, and that part is skipped.
  async exportChannelDuet(org, g, pages = []) {
    const headers = duetHeaders(org.uuid);
    const id = encodeURIComponent(g.channel.id);
    const B = `/v1/code/channels/${id}`;
    const label = `Project: ${g.name}`;
    const save = async (file, data) => this.zip.add(`${g.dir}/duet/${file}`, json(data));
    const quiet = (e) => { if (isAbort(e)) throw e; return e instanceof ApiError && e.status >= 400 && e.status < 500; };
    const first = async (urls, init = {}) => {
      let last = null;
      for (const url of urls) { try { return await this.client.json(url, { headers, ...init }); } catch (e) { if (!quiet(e)) throw e; last = e; } }
      throw last;
    };
    const today = new Date().toISOString().slice(0, 10);
    const items = [
      ['duet-project.json', [`/v1/code/aibo/project?channel_id=${id}&timeline_limit=200&include_replies=true&include_takes_hosted_voice_call=true`, `/v1/code/aibo/project?channel_id=${id}&omit_timeline=true&omit_app_fields=true&include_takes_hosted_voice_call=true`]],
      ['tasks.json', [`/v1/code/aibo/channels/${id}/tasks?limit=200&include_adopted=true&include_chat_stack=true&include_decision_put_aside=true&include_every_decision=true&include_today=true&today_on=${today}`, `/v1/code/aibo/channels/${id}/tasks?limit=200`]],
      ['timeline-with-replies.json', [`${B}/timeline?limit=200&include_replies=true`]],
      ['timeline-bound.json', [`${B}/timeline?limit=200&bound_only=true`]],
    ];
    let withReplies = null;
    let any = false;
    for (const [file, urls] of items) {
      try {
        const body = await first(urls);
        if (file === 'timeline-with-replies.json') withReplies = body;
        await save(file, body);
        any = true;
      } catch (e) { if (!quiet(e)) this.fail(org, label, `duet/${file}`, e); }
    }
    // Duet's file list (its own address, not the project page's files:list), a few folders deep.
    try {
      const entries = [];
      const seenPaths = new Set();
      const walk = async (path, depth) => {
        const body = await this.client.json(`/v1/code/aibo/channels/${id}/files/list`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(path ? { path } : {}) });
        for (const f of listIn(body, ['entries', 'files', 'data'])) {
          const fp = f?.path || f?.name;
          if (!fp || seenPaths.has(fp)) continue;
          seenPaths.add(fp);
          entries.push(f);
          if ((f.is_directory || f.type === 'directory') && depth < 4) { try { await walk(fp, depth + 1); } catch (e) { if (!quiet(e)) throw e; } }
        }
      };
      await walk('', 0);
      await save('files.json', { entries });
      any = true;
    } catch (e) { if (!quiet(e)) this.fail(org, label, 'duet/files.json', e); }
    // Each thread's own messages, as the thread opens in Duet (and in the project page).
    const roots = new Set();
    for (const page of [...[pages].flat(), withReplies]) {
      for (const r of page?.data || []) {
        if (Number(r?.reply_count) > 0 && r.id) roots.add(r.id);
        if (r?.thread_root_id) roots.add(r.thread_root_id);
        const ev = String(r?.body ?? '');
        if (ev.startsWith('{')) { try { const t = JSON.parse(ev)?.thread_root_id; if (t) roots.add(t); } catch { /* plain text */ } }
      }
    }
    await pool([...roots].filter((x) => /^cmsg_/.test(x)), 3, async (root) => {
      try {
        const body = await this.client.json(`${B}/threads/${encodeURIComponent(root)}?limit=200`, { headers });
        await save(`threads/${root}.json`, body);
        const rows = body?.data || body?.messages || [];
        const head = [pages].flat().flatMap((p) => p?.data || []).find((r) => r?.id === root);
        const title = sanitize(String(head?.body || rows[0]?.body || root).split('\n')[0], 60) || root;
        await this.zip.add(`${g.dir}/duet/threads/${root}.md`, timelineToMarkdown(title, [{ data: [...(head ? [head] : []), ...rows] }]).replace(/: project chat$/m, ': thread'));
        any = true;
      } catch (e) { if (!quiet(e)) this.fail(org, label, `duet/threads/${root}`, e); }
    });
    // Routines bound to the project's own chat session.
    const routines = [];
    for (const sid of g.channel.rootSessionIds || []) {
      const cse = `cse_${String(sid).split('_').slice(1).join('_')}`;
      try {
        const body = await this.client.json(`/v1/code/triggers?limit=100&persistent_session_id=${encodeURIComponent(cse)}`, { headers: triggerHeaders(org.uuid) });
        const list = listIn(body, ['data', 'triggers']);
        if (list.length) routines.push({ session: cse, triggers: list });
      } catch (e) { if (!quiet(e)) this.fail(org, label, 'duet/routines.json', e); }
    }
    if (routines.length) { await save('routines.json', routines); any = true; }
    if (any) this.counts.duetProjects = (this.counts.duetProjects || 0) + 1;
  }

  // Claude Duet's own account-wide parts: its home answer and the lists its pages ask for.
  async exportDuet(org, root) {
    this.emit('Claude Duet');
    const headers = duetHeaders(org.uuid);
    const quiet = (e) => { if (isAbort(e)) throw e; return e instanceof ApiError && e.status >= 400 && e.status < 500; };
    if (org.duet?.home) await this.zip.add(`${root}/duet/duet-home.json`, json(org.duet.home));
    if (org.duet?.rooms) await this.zip.add(`${root}/duet/rooms.json`, json(org.duet.rooms));
    for (const [file, url] of [['other-sessions.json', '/v1/code/aibo/other-sessions:list'], ['other-work-settings.json', '/v1/code/aibo/other-work-settings:get'], ['browser-windows.json', '/v1/code/aibo/browser-windows:list']]) {
      try {
        const body = await this.client.json(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
        await this.zip.add(`${root}/duet/${file}`, json(body));
      } catch (e) { if (!quiet(e)) this.fail(org, 'Claude Duet', file, e); else this.skipped.push({ organization: org.name, item: `Claude Duet: ${file}`, error: errText(e) }); }
    }
    try { await this.zip.add(`${root}/duet/channel-groups.json`, json(await this.client.json('/v1/code/channel-groups', { headers }))); } catch (e) { if (!quiet(e)) this.fail(org, 'Claude Duet', 'channel-groups.json', e); }
  }

  // A project's memory files, as its Memory settings page lists and opens them: the list, then each
  // file. Saved as memory/<path> with the file's text, plus memory.json with every record.
  async exportChannelMemory(org, g, headers) {
    const base = `/v1/code/memory/channel/${encodeURIComponent(g.channel.id)}/memories`;
    const list = [];
    try {
      let cursor = null;
      for (let page = 0; page < 50; page++) {
        const body = await this.client.json(`${base}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers });
        const rows = listIn(body, ['data', 'memories', 'items']);
        list.push(...rows);
        cursor = body?.next_cursor || body?.next_page || null;
        if (!cursor || !rows.length) break;
      }
    } catch (e) {
      if (isAbort(e)) throw e;
      if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) this.fail(org, `Project: ${g.name}`, 'project memory', e);
      else this.skipped.push({ organization: org.name, item: `Project memory: ${g.name}`, error: errText(e) });
      return;
    }
    const records = [];
    for (const m of list) {
      const mid = m?.id || m?.memory_id;
      let rec = m;
      if (mid) {
        try { const r = await this.client.json(`${base}/${encodeURIComponent(mid)}`, { headers }); rec = r?.memory || r || m; } catch (e) {
          if (isAbort(e)) throw e;
          if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) this.fail(org, `Project: ${g.name}`, `memory ${mid}`, e);
        }
      }
      records.push(rec);
      const text = rec?.content ?? rec?.text ?? rec?.body;
      const path = String(rec?.path || m?.path || `${mid || 'memory'}.md`).replace(/^\/+/, '');
      if (typeof text === 'string') { await this.zip.add(`${g.dir}/memory/${sanitizePath(path)}`, text, { date: toDate(rec?.updated_at) }); this.counts.memoryFiles++; }
    }
    await this.zip.add(`${g.dir}/memory/memory.json`, json(records));
  }

  async exportShares(org, B, root) {
    this.emit('Shared links');
    let shares;
    try { shares = await this.client.json(`${B}/shares`); } catch (e) { if (!skippable(e)) this.fail(org, 'Shared links', 'shared links', e); return; }
    if (!Array.isArray(shares) || !shares.length) return;
    await this.zip.add(`${root}/shared-links/shared-links.json`, json(shares.map((s) => ({ ...s, url: `https://claude.ai/share/${s.uuid}` }))));
    await pool(shares, 2, async (s) => {
      const name = sanitize(s.snapshot_name || 'shared chat', 60);
      try {
        const snap = await this.client.json(`${B}/chat_snapshots/${s.uuid}?rendering_mode=messages&render_all_tools=true`);
        await this.zip.add(`${root}/shared-links/${name} [${shortId(s.uuid)}].json`, json(snap), { date: toDate(s.updated_at || s.created_at) });
        this.counts.sharedLinks++;
      } catch (e) { this.fail(org, 'Shared links', `shared link ${name}`, e); }
    }, () => this.client.signal?.aborted);
  }

  async exportSettings(org, B, root) {
    this.emit('Settings');
    const items = [
      ['organization.json', B],
      ['styles.json', `${B}/list_styles`],
      ['connectors.json', `${B}/mcp/remote_servers`],
      ['sync-settings.json', `${B}/sync/settings`],
      ['scheduled-tasks.json', `${B}/cowork/scheduled_tasks`],
      ['published-artifacts.json', `${B}/published_artifacts?limit=100&offset=0`],
      ['memory-settings.json', `${B}/memory/settings`],
      ['notification-preferences.json', `${B}/notification/preferences`],
      ['feature-settings.json', `${B}/feature_settings`],
    ];
    await pool(items, 3, async ([file, url]) => {
      try { await this.zip.add(`${root}/settings/${file}`, json(await this.client.json(url))); } catch (e) { if (!skippable(e)) this.fail(org, 'Settings', file, e); }
    }, () => this.client.signal?.aborted);
    // Claude Code on the web and the rest of the account, asked for the way claude.ai's own pages ask.
    // Accounts without a feature answer with an error, which is skipped.
    const headers = codeHeaders(org.uuid);
    const extras = [
      ['claude-code-scheduled-tasks.json', ['/v1/code/triggers?limit=100&exclude_session_bound_one_shots=false', '/v1/code/triggers?limit=100'], triggerHeaders(org.uuid)],
      ['claude-code-webhook-triggers.json', ['/v1/code/webhook-triggers'], triggerHeaders(org.uuid)],
      ['claude-code-environments.json', [`/v1/environment_providers/private/organizations/${encodeURIComponent(org.uuid)}/environments?limit=1000`], headers],
      ['plugins.json', [`${B}/plugins/list-plugins?enabled_only=true&limit=1000`]],
      ['connectors-with-connection.json', [`${B}/mcp/remote_servers_with_connection`]],
      // Where you are signed in, as Settings > Account lists it.
      ['signed-in-sessions.json', ['/api/auth/sessions/list-active?page=1&per_page=100&application_slug=claude-ai']],
      ['trusted-devices.json', ['/api/auth/trusted_devices']],
    ];
    for (const [file, urls, h] of extras) {
      for (const [i, url] of urls.entries()) {
        try { await this.zip.add(`${root}/settings/${file}`, json(await this.client.json(url, h ? { headers: h } : undefined))); break; } catch (e) {
          if (isAbort(e)) throw e;
          if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) { this.fail(org, 'Settings', file, e); break; }
          if (i === urls.length - 1) this.skipped.push({ organization: org.name, item: file, error: errText(e) });
        }
      }
    }
    await this.exportRoutines(org, root);
    // Each run of a routine or scheduled task is a session; list them in one place, with where they are.
    const runs = (org.sessions || []).filter((x) => x.kind === 'scheduled').map((x) => ({
      session_id: x.sessionId, title: x.title, status: x.status, created_at: x.created_at, updated_at: x.updated_at,
      trigger_id: x.raw?.trigger_id || x.raw?.trigger?.id || null,
    }));
    if (runs.length) await this.zip.add(`${root}/settings/routine-runs.json`, json(runs));
    await this.exportLibrary(org, root);
  }

  // Routines: the lists claude.ai's pages ask for, plus each routine named by a run, read by its id
  // (a project's routines can be missing from the lists).
  async exportRoutines(org, root) {
    const h = { headers: triggerHeaders(org.uuid) };
    const byId = new Map();
    const tried = [];
    for (const url of ['/v1/code/triggers?limit=100&tags=cowork-scheduled', '/v1/code/triggers?limit=100&tags=cowork-scheduled&omit_system_prompts=true']) {
      try { for (const t of listIn(await this.client.json(url, h), ['data', 'triggers'])) if (t?.id && !byId.has(t.id)) byId.set(t.id, t); break; } catch (e) {
        if (isAbort(e)) throw e;
        if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) { this.fail(org, 'Settings', 'routines.json', e); break; }
        tried.push(e);
      }
    }
    const fromRuns = new Set((org.sessions || []).map((x) => x.raw?.trigger_id || x.raw?.trigger?.id).filter(Boolean));
    for (const id of fromRuns) {
      if (byId.has(id)) continue;
      try { const t = await this.client.json(`/v1/code/triggers/${encodeURIComponent(id)}`, h); byId.set(id, t?.trigger || t); } catch (e) {
        if (isAbort(e)) throw e;
        if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) this.fail(org, 'Settings', `routine ${id}`, e);
        else tried.push(e);
      }
    }
    if (byId.size) await this.zip.add(`${root}/settings/routines.json`, json({ data: [...byId.values()] }));
    else if (tried.length) this.skipped.push({ organization: org.name, item: 'routines.json', error: errText(tried.at(-1)) });
  }

  // Artifacts and Claude Docs in the library: the list, the folders, and each one's record. Their pages
  // are served from another site, which this extension does not fetch from, so the content is not included.
  async exportLibrary(org, root) {
    const q = `org=${encodeURIComponent(org.uuid)}`;
    const items = [];
    try {
      const seen = new Set();
      let cursor = null;
      for (let page = 0; page < 200; page++) {
        const body = await this.client.json(`/api/frame/artifacts?rel=all&empty=exclude&limit=48&${q}&with_folder=true&through_folders=true&sort=last_viewed${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: WEB_HEADERS });
        const list = listIn(body, ['artifacts', 'data', 'items', 'results']);
        let fresh = 0;
        for (const a of list) { const id = a?.uuid || a?.id || a?.slug; if (id && !seen.has(id)) { seen.add(id); items.push(a); fresh++; } }
        cursor = body?.next_cursor || body?.cursor || null;
        if (!cursor || !fresh) break;
      }
    } catch (e) {
      if (isAbort(e)) throw e;
      if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) { this.fail(org, 'Artifacts and Docs', 'library list', e); return; }
      this.skipped.push({ organization: org.name, item: 'Artifacts and Docs library', error: errText(e) });
    }
    // claude.ai's library page also lists everything you made with this compact list.
    const frames = [];
    try {
      const seen = new Set(items.map((a) => a?.uuid || a?.id || a?.slug));
      let cursor = null;
      for (let page = 0; page < 200; page++) {
        const body = await this.client.json(`/api/frame/frames?limit=48&${q}&view=compact${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: WEB_HEADERS });
        const list = listIn(body, ['frames', 'data', 'items', 'results', 'artifacts']);
        frames.push(...list);
        for (const a of list) { const id = a?.uuid || a?.id || a?.slug; if (id && !seen.has(id)) { seen.add(id); items.push(a); } }
        cursor = body?.next_cursor || null;
        if (!cursor || !list.length) break;
      }
    } catch (e) {
      if (isAbort(e)) throw e;
      if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) this.fail(org, 'Artifacts and Docs', 'library frames', e);
      else this.skipped.push({ organization: org.name, item: 'Artifacts and Docs library (compact list)', error: errText(e) });
    }
    if (frames.length) await this.zip.add(`${root}/library/frames.json`, json(frames));
    if (!items.length) return;
    await this.zip.add(`${root}/library/artifacts.json`, json(items));
    for (const [file, url] of [['folders.json', `/api/frame/folders?${q}&counts=1`], ['shared-folders.json', `/api/frame/folders?${q}&rel=shared&limit=100`]]) {
      try { await this.zip.add(`${root}/library/${file}`, json(await this.client.json(url))); } catch (e) { if (isAbort(e)) throw e; }
    }
    await pool(items, 3, async (a) => {
      const id = a.uuid || a.id || a.slug;
      const name = `${sanitize(a.title || a.name || 'artifact', 60)} [${shortId(id)}]`;
      try {
        const rec = await this.client.json(`/api/frame/resident/${encodeURIComponent(id)}?${q}`);
        await this.zip.add(`${root}/library/items/${name}.json`, json(rec), { date: toDate(a.updated_at) });
        this.counts.libraryItems++;
      } catch (e) { if (isAbort(e)) throw e; if (!skippable(e)) this.fail(org, 'Artifacts and Docs', name, e); }
    }, () => this.client.signal?.aborted);
  }
}

// Headers claude.ai's web pages send with their own requests.
const WEB_HEADERS = { 'anthropic-client-platform': 'web_claude_ai', 'x-frame-platform': 'web', 'x-frame-surface': 'chat', 'x-frame-cp': 'go' };

// The first array in a list answer, under any of the usual keys.
function listIn(body, keys) {
  if (Array.isArray(body)) return body;
  for (const k of keys) if (Array.isArray(body?.[k])) return body[k];
  return [];
}

const README = `# Claude export

Made with the ${NAME} browser extension from your claude.ai account.
Start with index.md: it links to every exported chat.

## Layout

    index.md                      every chat, newest first, linked
    manifest.json                 what was selected, counts, and anything that failed
    account/                      your account and profile
    <Organization>/
      chats/<date> <title> [id]/
        conversation.md           readable transcript (the branch that was open last)
        conversation.json         the complete conversation as claude.ai returns it, every branch
        attachments/              text of pasted and attached documents
        files/uploads/            files you uploaded
        files/outputs/            files Claude created for you
        artifacts/                the latest version of each artifact
        artifacts/versions/       every earlier version, oldest first
        widgets/                  inline visualisations
      projects/<name> [id]/
        project.json, instructions.md, memory.md
        knowledge/                project documents; knowledge/files/ holds uploaded files
        chats/                    the chats in this project, same layout as above
      memory/                     memory.md plus the individual memory files
      skills/                     skills.json, and a .skill file for each skill you added
      claude-code-sessions/       session.json, events.jsonl and transcript.md for each session,
                                  including scheduled task runs and Cowork sessions
      projects-with-threads/<project> [id]/
        project.json, project-details.json, project-config.json, artifacts.json
        memory/                   the project's memory files, and memory.json with every record
        memberships.json, agent.json  who is in the project, and the agent that answers there
        project-files.json        the names and sizes of the project's files
        moved-chats.json          chats that were moved into the project
        project-chat.md           the project chat as you saw it, from its timeline
        timeline.json             the project chat's messages and thread starts, as claude.ai returns them
        attachments.json, pull-requests.json
        duet/                     the project as Claude Duet shows it: duet-project.json, tasks.json
                                  (tasks and decisions), files.json, timeline-with-replies.json,
                                  routines.json, and threads/<id>.md and .json with each thread's messages
        project-chat/             the project's own chat with Claude
        threads/<date> <title> [id]/
          thread.md               your messages and Claude's replies, as you saw them
          transcript.md           the full working log; events.jsonl holds every raw event
      duet/                       Claude Duet's home answer, its rooms list, other sessions, work settings and browser windows
      shared-links/               the links you shared and a snapshot of each shared chat
      settings/                   styles, connectors, plugins, preferences, Claude Code scheduled tasks,
                                  routines and their runs, and cloud environments (these can hold
                                  environment variables)
      library/                    your Artifacts and Claude Docs: the lists, folders and each one's record

File names are cleaned so they work on any operating system; when two names collide a number is added.
If something could not be downloaded it is listed under "failed" in manifest.json.
`;
