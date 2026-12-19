// What the user ticked. One entry per organization.
import { fmtBytes, plural } from './util.js';

// Everything of the user's own is ticked. A teammate's shared project starts unticked unless the
// user has chats in it (its chats, if any, are the user's own and stay ticked either way).
export function defaultSelection(scan) {
  const sel = { orgs: {} };
  for (const org of scan.orgs) {
    sel.orgs[org.uuid] = {
      chats: new Set(org.chats.map((c) => c.uuid)),
      projectKnowledge: new Set(org.projects.filter((p) => p.mine || p.chatCount > 0).map((p) => p.uuid)),
      sessions: new Set(org.sessions.map((s) => s.id)),
      channels: new Set((org.channels || []).map((c) => c.id)),
      chatFiles: true,
      artifacts: true,
      memory: true,
      skills: true,
      builtinSkills: false,
      shares: true,
      settings: true,
      duet: true,
    };
  }
  return sel;
}

export function emptySelection(scan) {
  const sel = { orgs: {} };
  for (const org of scan.orgs) {
    sel.orgs[org.uuid] = {
      chats: new Set(), projectKnowledge: new Set(), sessions: new Set(), channels: new Set(),
      chatFiles: false, artifacts: false, memory: false, skills: false, builtinSkills: false, shares: false, settings: false, duet: false,
    };
  }
  return sel;
}

export function summarize(scan, sel) {
  const t = { chats: 0, projects: 0, sessions: 0, threads: 0, fileBytes: 0, fileCount: 0, sized: 0, extras: 0, sizing: false, anything: false };
  for (const org of scan.orgs) {
    const s = sel.orgs[org.uuid];
    if (!s) continue;
    t.projects += s.projectKnowledge.size;
    for (const x of org.sessions) if (s.sessions.has(x.id)) { if (x.kind === 'project') t.threads++; else t.sessions++; }
    t.extras += s.channels?.size || 0;
    for (const c of org.chats) {
      if (!s.chats.has(c.uuid)) continue;
      t.chats++;
      if (s.chatFiles) {
        if (c.fileBytes != null) { t.fileBytes += c.fileBytes; t.fileCount += c.fileCount; t.sized++; }
        else t.sizing = true;
      }
    }
    const hasMemory = org.memory.chars > 0 || org.memory.entries.length > 0;
    if (s.memory && hasMemory) t.extras++;
    if (s.skills && org.skills.length) t.extras++;
    if (s.shares && org.shares.length) t.extras++;
    if (s.settings) t.extras++;
    if (s.duet && org.duet) t.extras++;
  }
  t.anything = t.chats + t.projects + t.sessions + t.threads + t.extras > 0;
  return t;
}

export function summaryText(t) {
  const parts = [];
  if (t.chats) parts.push(plural(t.chats, 'chat'));
  if (t.projects) parts.push(plural(t.projects, 'project'));
  if (t.sessions) parts.push(plural(t.sessions, 'Claude Code session'));
  if (t.threads) parts.push(plural(t.threads, 'project thread'));
  // Some files only show up when a chat is read in full, so the scan's count is a lower bound.
  if (t.fileCount) parts.push(`at least ${plural(t.fileCount, 'chat file')} (${fmtBytes(t.fileBytes)})`);
  return parts.join(' · ') || (t.anything ? 'Account data only' : 'Nothing selected');
}
