// Turns raw conversation JSON into readable files: Markdown transcripts, artifact files, widgets.

const CODE_EXT = {
  python: 'py', javascript: 'js', typescript: 'ts', jsx: 'jsx', tsx: 'tsx', bash: 'sh', shell: 'sh', sh: 'sh', zsh: 'sh',
  sql: 'sql', toml: 'toml', yaml: 'yaml', yml: 'yml', json: 'json', html: 'html', css: 'css', scss: 'scss', java: 'java',
  kotlin: 'kt', swift: 'swift', go: 'go', rust: 'rs', ruby: 'rb', php: 'php', c: 'c', cpp: 'cpp', 'c++': 'cpp', csharp: 'cs',
  'c#': 'cs', r: 'r', lua: 'lua', perl: 'pl', haskell: 'hs', scala: 'scala', dart: 'dart', markdown: 'md', xml: 'xml',
  dockerfile: 'dockerfile', makefile: 'mk', powershell: 'ps1', graphql: 'graphql', latex: 'tex', tex: 'tex', csv: 'csv',
  text: 'txt', plaintext: 'txt', ini: 'ini', diff: 'diff', nix: 'nix', elixir: 'ex', clojure: 'clj', vue: 'vue', svelte: 'svelte',
};

export function artifactExt(type, language) {
  switch (type) {
    case 'text/markdown': return 'md';
    case 'text/html': return 'html';
    case 'application/vnd.ant.react': return 'jsx';
    case 'image/svg+xml': return 'svg';
    case 'application/vnd.ant.mermaid': return 'mmd';
    case 'text/plain': return 'txt';
    case 'text/csv': return 'csv';
    case 'application/json': return 'json';
    case 'application/vnd.ant.code': {
      const l = String(language || '').toLowerCase();
      return CODE_EXT[l] || (/^[a-z0-9]{1,8}$/.test(l) ? l : 'txt');
    }
    default: return 'txt';
  }
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|log|ini|cfg|conf|env|tex|rst|org|svg|diff|patch|graphql|proto|lua|r|swift|dart|scala|pl|ex|exs|clj|hs|nix|vue|svelte|ipynb)$/i;

// Pasted or uploaded text attachments carry their extracted text, not the original bytes.
export function attachmentFileName(att) {
  const name = att.file_name || 'pasted-text';
  return TEXT_EXT.test(name) ? name : `${name}.txt`;
}

// The messages on the branch the user last had open, oldest first.
export function activePath(chat) {
  const msgs = chat.chat_messages || [];
  const byId = new Map(msgs.map((m) => [m.uuid, m]));
  let leaf = byId.get(chat.current_leaf_message_uuid);
  if (!leaf) leaf = msgs.reduce((a, m) => (!a || String(m.created_at) > String(a.created_at) ? m : a), null);
  const path = [];
  const seen = new Set();
  for (let m = leaf; m && !seen.has(m.uuid); m = byId.get(m.parent_message_uuid)) { seen.add(m.uuid); path.push(m); }
  return path.reverse();
}

export function branchCount(chat) {
  const msgs = chat.chat_messages || [];
  const parents = new Set(msgs.map((m) => m.parent_message_uuid));
  return msgs.filter((m) => !parents.has(m.uuid)).length;
}

function fence(text) {
  let longest = 2;
  for (const m of String(text).matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(longest + 1);
}

function cap(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} more characters; the full text is in conversation.json)` : s;
}

function code(text, lang = '') {
  const f = fence(text);
  return `${f}${lang}\n${text}\n${f}`;
}

function details(summary, body) {
  return `<details>\n<summary>${String(summary).replace(/[<>]/g, ' ').replace(/\s+/g, ' ').slice(0, 200)}</summary>\n\n${body}\n\n</details>`;
}

function resultText(block) {
  const c = block.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return c == null ? '' : JSON.stringify(c, null, 2);
  return c.map((x) => (x?.type === 'text' ? x.text : x?.type === 'image' ? '[image]' : JSON.stringify(x))).join('\n');
}

const mdLink = (label, path) => `[${String(label).replace(/[[\]]/g, ' ')}](<${path}>)`;

function when(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

// links: { files: Map(file_uuid -> relative path), attachments: Map(id -> path), artifacts: Map(identifier -> path) }
export function chatToMarkdown(chat, links = {}, extra = {}) {
  const path = activePath(chat);
  const total = (chat.chat_messages || []).length;
  const branches = branchCount(chat);
  const out = [];
  out.push(`# ${chat.name || 'Untitled chat'}`, '');
  const meta = [
    ['Created', when(chat.created_at)],
    ['Updated', when(chat.updated_at)],
    ['Model', chat.model],
    ['Project', extra.projectName],
    ['Starred', chat.is_starred ? 'yes' : ''],
    ['Link', chat.uuid ? `https://claude.ai/chat/${chat.uuid}` : ''],
  ].filter(([, v]) => v);
  for (const [k, v] of meta) out.push(`- **${k}:** ${v}`);
  if (branches > 1) out.push(`- **Branches:** this chat was edited or retried, so it has ${branches} branches. This transcript follows the one that was open last (${path.length} of ${total} messages). Every branch is in conversation.json.`);
  if (chat.summary) out.push('', `> ${String(chat.summary).replace(/\n+/g, ' ')}`);
  out.push('');

  for (const m of path) {
    out.push('---', '', `## ${m.sender === 'human' ? 'You' : 'Claude'}${m.created_at ? `  ·  ${when(m.created_at)}` : ''}`, '');
    const blocks = Array.isArray(m.content) && m.content.length ? m.content : [{ type: 'text', text: m.text || '' }];
    for (const b of blocks) {
      if (b.type === 'text') {
        if (b.text) out.push(b.text, '');
      } else if (b.type === 'thinking') {
        if (b.thinking) out.push(details('Thinking', b.thinking), '');
      } else if (b.type === 'tool_use') {
        const input = b.input || {};
        if (b.name === 'artifacts') {
          const label = input.title || input.id || 'artifact';
          const target = links.artifacts?.get(input.id);
          out.push(`> **Artifact (${input.command || 'create'}):** ${target ? mdLink(label, target) : label}`, '');
        } else if (b.name === 'visualize:show_widget') {
          const target = links.widgets?.get(b.id);
          out.push(`> **Widget:** ${target ? mdLink(input.title || 'widget', target) : input.title || 'widget'}`, '');
        } else {
          const note = b.message ? ` — ${b.message}` : '';
          out.push(details(`Tool: ${b.name}${note}`, code(cap(JSON.stringify(input, null, 2), 4000), 'json')), '');
        }
      } else if (b.type === 'tool_result') {
        const text = resultText(b);
        if (text && b.name !== 'artifacts') out.push(details(`Result: ${b.name || 'tool'}${b.is_error ? ' (error)' : ''}`, code(cap(text, 4000))), '');
      } else if (b.type === 'token_budget') {
        // bookkeeping only
      } else if (b.type) {
        out.push(`> _(${b.type} block: see conversation.json)_`, '');
      }
    }
    const attached = [];
    for (const a of m.attachments || []) {
      const target = links.attachments?.get(a.id);
      attached.push(`- Attachment: ${target ? mdLink(a.file_name || 'pasted text', target) : a.file_name || 'pasted text'}`);
    }
    for (const f of m.files || []) {
      const target = links.files?.get(f.file_uuid);
      attached.push(`- File: ${target ? mdLink(f.file_name || f.file_uuid, target) : f.file_name || f.file_uuid}`);
    }
    if (attached.length) out.push(...attached, '');
  }
  return out.join('\n');
}

// Whether a chat used the artifacts tool at all.
export function hasArtifactCalls(chat) {
  for (const m of chat.chat_messages || []) for (const b of m.content || []) if (b.type === 'tool_use' && b.name === 'artifacts') return true;
  return false;
}

// Fallback when the version-history endpoint has nothing: rebuild artifacts from the tool calls.
export function artifactsFromToolCalls(chat) {
  const arts = new Map();
  const msgs = [...(chat.chat_messages || [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  for (const m of msgs) {
    for (const b of m.content || []) {
      if (b.type !== 'tool_use' || b.name !== 'artifacts') continue;
      const i = b.input || {};
      if (!i.id) continue;
      const a = arts.get(i.id) || { id: i.id, versions: [] };
      arts.set(i.id, a);
      if (i.type) a.type = i.type;
      if (i.title) a.title = i.title;
      if (i.language) a.language = i.language;
      let content;
      if (i.command === 'update') {
        const prev = a.versions.at(-1)?.content;
        if (prev == null || typeof i.old_str !== 'string' || !prev.includes(i.old_str)) continue;
        content = prev.replace(i.old_str, () => i.new_str ?? '');
      } else if (typeof i.content === 'string') {
        content = i.content;
      } else continue;
      a.versions.push({ content, message_uuid: m.uuid, created_at: m.created_at, command: i.command || 'create' });
    }
  }
  return [...arts.values()].filter((a) => a.versions.length);
}

// Inline visualisations (show_widget tool calls): [{id, title, code, created_at}]
export function widgetsOf(chat) {
  const out = [];
  for (const m of chat.chat_messages || []) {
    for (const b of m.content || []) {
      if (b.type === 'tool_use' && b.name === 'visualize:show_widget' && typeof b.input?.widget_code === 'string') {
        out.push({ id: b.id, title: b.input.title || 'widget', code: b.input.widget_code, created_at: m.created_at });
      }
    }
  }
  return out;
}

// Best-effort readable log of a Claude Code web session from its event list.
// Claude Code event logs come in more than one shape: the message can sit on the event itself, under
// `data`, or under `<type>.internal_anthropic_catchall` (sessions started from claude.ai projects).
export function eventParts(ev) {
  const p = ev?.payload || ev || {};
  const type = ev?.event_type || p.type || (p.user ? 'user' : p.assistant ? 'assistant' : undefined);
  const inner = (type && p[type]?.internal_anthropic_catchall) || p.internal_anthropic_catchall || (type && p[type]) || p.data || p;
  const message = inner?.message || p.message || p.data?.message;
  return { type, message, content: message?.content ?? p.content, origin: inner?.inbound_origin || p.inbound_origin || '', inner };
}

export function sessionToMarkdown(session, events) {
  const out = [`# ${session.title || 'Claude Code session'}`, ''];
  for (const [k, v] of [['Created', when(session.created_at)], ['Updated', when(session.updated_at)], ['Status', session.session_status || session.status], ['Model', session.configured_model]]) if (v) out.push(`- **${k}:** ${v}`);
  out.push('');
  const textOf = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => {
    if (x?.type === 'text') return x.text;
    if (x?.type === 'thinking') return x.thinking ? details('Thinking', x.thinking) : '';
    if (x?.type === 'tool_use') return details(`Tool: ${x.name}`, code(cap(JSON.stringify(x.input ?? {}, null, 2), 4000), 'json'));
    if (x?.type === 'tool_result') return details('Result', code(cap(resultText(x), 4000)));
    return '';
  }).filter(Boolean).join('\n\n') : '';
  let shown = 0;
  for (const ev of events) {
    const { type, content } = eventParts(ev);
    if (type !== 'user' && type !== 'assistant') continue;
    const body = textOf(content);
    if (!body) continue;
    out.push('---', '', `## ${type === 'user' ? 'You' : 'Claude'}${ev.created_at ? `  ·  ${when(ev.created_at)}` : ''}`, '', body, '');
    shown++;
  }
  if (!shown) out.push('_No readable messages were found in the event log. The raw events are in events.jsonl._');
  return out.join('\n');
}

const unescapeXml = (s) => String(s).replace(/&(#\d+|#x[0-9a-f]+|lt|gt|quot|apos|amp);/gi, (m, e) => {
  const k = e.toLowerCase();
  if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
  return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[k];
});
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? unescapeXml(m[1]) : ''; };

// The person's own messages, as a claude.ai project delivers them to its Claude sessions: each one is a
// <message from="human" ...> element inside the session's incoming events.
export function humanMessagesIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/<message\b([^>]*)>([\s\S]*?)<\/message>/g)) {
    const tag = m[1];
    if (attr(tag, 'from') !== 'human') continue;
    out.push({ id: attr(tag, 'id'), author: attr(tag, 'author') || 'You', sent_at: attr(tag, 'sent-at'), text: unescapeXml(m[2]).trim(), files: tag.includes('has-files="true"') });
  }
  return out;
}

// The project and thread ids named in a project session's events (chan_..., cmsg_...).
export function projectIdsIn(events) {
  for (const ev of events) {
    const { content } = eventParts(ev);
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((x) => x?.text || '').join('\n') : '';
    const chan = text.match(/<project id="(chan_[A-Za-z0-9_-]+)"(?:[^>]*name="([^"]*)")?/);
    if (chan) {
      const thread = text.match(/<thread ts="(cmsg_[A-Za-z0-9_-]+)"/);
      return { channel: chan[1], channelName: chan[2] ? unescapeXml(chan[2]) : '', thread: thread?.[1] || '' };
    }
  }
  return null;
}

// A project thread or project chat as the person saw it: their messages, Claude's replies and the
// choices Claude asked them to make. The full working log stays in transcript.md and events.jsonl.
export function threadToMarkdown(session, events, { kind = 'Thread', project = '' } = {}) {
  const out = [`# ${session.title || kind}`, ''];
  for (const [k, v] of [['Project', project], ['Kind', kind], ['Started', when(session.created_at)], ['Updated', when(session.updated_at)]]) if (v) out.push(`- **${k}:** ${v}`);
  out.push('');
  const seen = new Set();
  let shown = 0;
  const push = (who, at, body) => { out.push('---', '', `## ${who}${at ? `  ·  ${when(at)}` : ''}`, '', body, ''); shown++; };
  for (const ev of events) {
    const { type, content, origin } = eventParts(ev);
    if (type === 'user') {
      // Only messages the person wrote; notes from other Claude sessions and system notes are left out.
      if (origin && !/human/.test(origin)) continue;
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((x) => (x?.type === 'text' ? x.text : '')).join('\n') : '';
      for (const m of humanMessagesIn(text)) {
        const key = m.id || `${m.author}|${m.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        push(m.author, m.sent_at || ev.created_at, `${m.text}${m.files ? '\n\n_(files were attached)_' : ''}`);
      }
    } else if (type === 'assistant' && Array.isArray(content)) {
      for (const x of content) {
        if (x?.type !== 'tool_use') continue;
        const name = String(x.name || '');
        const input = x.input || {};
        if (/hearthbot__(post_message|edit_message)$/.test(name) && input.text) {
          push(name.endsWith('edit_message') ? 'Claude (edited a message)' : 'Claude', ev.created_at, input.text);
        } else if (/hearthbot__request_decision$/.test(name)) {
          const opts = (input.options || []).map((o, i) => `${i + 1}. **${o.label}**${i === input.recommended ? ' (recommended)' : ''}: ${o.consequence || ''}`);
          push('Claude asked', ev.created_at, [input.question, '', ...opts, input.reason ? `\n_${input.reason}_` : ''].join('\n'));
        } else if (/hearthbot__update_progress_checklist$/.test(name) && input.text) {
          push('Claude (checklist)', ev.created_at, code(input.text));
        }
      }
    }
  }
  if (!shown) out.push('_No messages were found. The full log is in transcript.md and events.jsonl._');
  return out.join('\n');
}

// A project chat as claude.ai's timeline returns it: the person's and Claude's top-level messages,
// oldest first. Threads keep their own folders; here each thread start is noted.
export function timelineToMarkdown(name, pages, { threadTitles = new Map() } = {}) {
  const rows = [];
  for (const page of [pages].flat()) for (const r of page?.data || []) rows.push(r);
  const seen = new Set();
  const list = rows.filter((r) => r?.id && !seen.has(r.id) && seen.add(r.id)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const out = [`# ${name}: project chat`, ''];
  for (const r of list) {
    const body = String(r.body ?? '');
    let event = null;
    if (body.startsWith('{')) { try { event = JSON.parse(body); } catch { /* plain text */ } }
    if (event?.kind) {
      const title = threadTitles.get(event.thread_root_id) || event.title || '';
      out.push(`_${when(r.created_at)}: ${event.kind.replace(/_/g, ' ')}${title ? `: ${title}` : ''}_`, '');
      continue;
    }
    const who = r.author_session_id || r.author_agent_id ? 'Claude' : (r.author_name || r.author?.display_name || 'You');
    const replies = Number(r.reply_count) || 0;
    out.push('---', '', `## ${who}  ·  ${when(r.created_at)}`, '', body, '');
    if (replies) out.push(`_${replies} ${replies === 1 ? 'reply' : 'replies'} in a thread_`, '');
  }
  if (!list.length) out.push('_The timeline was empty._');
  return out.join('\n');
}
