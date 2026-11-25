// Phase 3: download what was ticked and write it into the zip.
import { CHAT_QUERY, orgBase, codeHeaders, ApiError, OutsideSiteError } from './api.js';
import { pool, sanitize, sanitizePath, shortId, isoDay, toDate, json, errText } from './util.js';
import { NAME } from './brand.js';
import { chatToMarkdown, artifactExt, attachmentFileName, hasArtifactCalls, artifactsFromToolCalls, widgetsOf, sessionToMarkdown, branchCount } from './render.js';
import { listChatFiles } from './scan.js';

const BIG = 8 * 1024 * 1024; // files above this are streamed into the zip instead of buffered
const isAbort = (e) => e?.name === 'AbortError';
const skippable = (e) => e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 405);

export class Exporter {
  constructor({ client, scan, selection, zip, onProgress = () => {}, version = '' }) {
    Object.assign(this, { client, scan, selection, zip, onProgress, version });
    this.failed = [];
    this.done = 0;
    this.total = 0;
    this.current = '';
    this.index = [];
    this.counts = { chats: 0, messages: 0, attachments: 0, chatFiles: 0, artifacts: 0, artifactVersions: 0, projects: 0, projectDocs: 0, projectFiles: 0, memoryFiles: 0, skills: 0, sessions: 0, sharedLinks: 0 };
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
      this.total += s.chats.size + s.projectKnowledge.size + s.sessions.size + (s.memory ? 1 : 0) + (s.skills ? 1 : 0) + (s.shares ? 1 : 0) + (s.settings ? 1 : 0);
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
            project_knowledge: s.projectKnowledge.size, projects_available: o.projects.length, claude_code_sessions: s.sessions.size,
            memory: s.memory, skills: s.skills, builtin_skill_files: s.builtinSkills, shared_links: s.shares, settings: s.settings,
          },
        };
      }),
      counts: this.counts,
      zip_entries: this.zip.count + 1,
      failed: this.failed,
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
    for (const sess of org.sessions) {
      if (!s.sessions.has(sess.id)) continue;
      await this.exportSession(org, root, sess);
      this.step();
    }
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

  async exportSession(org, root, sess) {
    this.emit(`Claude Code: ${sess.title}`);
    const headers = codeHeaders(org.uuid);
    const dir = this.uniqueDir(`${root}/claude-code-sessions/${isoDay(sess.created_at)} ${sanitize(sess.title, 60)} [${shortId(sess.id)}]`);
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
    this.index.push({ org: org.name, project: 'Claude Code sessions', name: sess.title, updated_at: sess.updated_at || sess.created_at, path: `${dir}/transcript.md` });
    this.counts.sessions++;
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
  }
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
      claude-code-sessions/       session.json, events.jsonl and transcript.md for each session
      shared-links/               the links you shared and a snapshot of each shared chat
      settings/                   styles, connectors, preferences

File names are cleaned so they work on any operating system; when two names collide a number is added.
If something could not be downloaded it is listed under "failed" in manifest.json.
`;
