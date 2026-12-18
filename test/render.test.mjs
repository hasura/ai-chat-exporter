// Readable transcripts for project threads, project chats and Claude Code sessions.
//   node test/render.test.mjs
import assert from 'node:assert/strict';
import { threadToMarkdown, timelineToMarkdown, sessionToMarkdown, humanMessagesIn, projectIdsIn, eventParts } from '../src/render.js';
import { sessionKind } from '../src/scan.js';

// Event shapes: on the event, under data, and under <type>.internal_anthropic_catchall.
const msg = { role: 'user', content: 'hello' };
assert.equal(eventParts({ type: 'user', message: msg }).content, 'hello');
assert.equal(eventParts({ event_type: 'user', payload: { data: { message: msg } } }).content, 'hello');
const wrapped = eventParts({ user: { internal_anthropic_catchall: { inbound_origin: 'hearth_human', message: msg } } });
assert.equal(wrapped.type, 'user');
assert.equal(wrapped.content, 'hello');
assert.equal(wrapped.origin, 'hearth_human');

// The person's messages are pulled out of the wake that carries them, with entities decoded.
const wake = '<wake><project id="chan_AAA" name="A &amp; B"><thread ts="cmsg_root"><message from="human" author="Dana" id="cmsg_1" sent-at="2026-12-18T10:00:00Z" has-files="true">x &lt; y &#39;ok&#39;</message><message from="system" id="cmsg_2">not a person</message></thread></project></wake>';
assert.deepEqual(humanMessagesIn(wake), [{ id: 'cmsg_1', author: 'Dana', sent_at: '2026-12-18T10:00:00Z', text: "x < y 'ok'", files: true }]);
assert.deepEqual(projectIdsIn([{ user: { internal_anthropic_catchall: { message: { content: wake } } } }]), { channel: 'chan_AAA', channelName: 'A & B', thread: 'cmsg_root' });

// thread.md: the person's words and Claude's posted replies, deduplicated, without notes between sessions.
const events = [
  { created_at: '2026-12-18T10:00:01Z', user: { internal_anthropic_catchall: { inbound_origin: 'hearth_human', message: { content: wake } } } },
  { created_at: '2026-12-18T10:00:02Z', user: { internal_anthropic_catchall: { inbound_origin: 'hearth_human', message: { content: wake } } } },
  { created_at: '2026-12-18T10:00:03Z', user: { internal_anthropic_catchall: { inbound_origin: 'hearth_agent', message: { content: '<message from="human" id="cmsg_9">relayed copy</message>' } } } },
  { created_at: '2026-12-18T10:00:04Z', assistant: { internal_anthropic_catchall: { message: { content: [
    { type: 'thinking', thinking: 'private' },
    { type: 'tool_use', name: 'Bash', input: { command: 'ls' } },
    { type: 'tool_use', name: 'mcp__hearthbot__post_message', input: { text: 'Done.' } },
    { type: 'tool_use', name: 'mcp__hearthbot__edit_message', input: { text: 'Done, edited.' } },
    { type: 'tool_use', name: 'mcp__hearthbot__update_progress_checklist', input: { text: '✓ step' } },
  ] } } } },
];
const md = threadToMarkdown({ title: 'T', created_at: '2026-12-18T10:00:00Z' }, events, { project: 'A & B' });
assert.equal((md.match(/## Dana/g) || []).length, 1, 'a message seen twice is shown once');
assert.match(md, /x < y 'ok'/);
assert.match(md, /_\(files were attached\)_/);
assert.doesNotMatch(md, /relayed copy|private|"command"/);
assert.match(md, /## Claude  ·  2026-12-18 10:00 UTC\n\nDone\./);
assert.match(md, /Claude \(edited a message\)/);
assert.match(md, /Claude \(checklist\)/);
assert.match(threadToMarkdown({ title: 'Empty' }, []), /No messages were found/);

// The full transcript keeps tool calls but leaves out empty thinking blocks.
const full = sessionToMarkdown({ title: 'T' }, events);
assert.match(full, /Tool: Bash/);
assert.doesNotMatch(sessionToMarkdown({ title: 'T' }, [{ assistant: { internal_anthropic_catchall: { message: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'hi' }] } } } }]), /Thinking/);

// project-chat.md from the timeline: oldest first, event rows as notes, thread replies counted.
const timeline = { data: [
  { id: 'cmsg_3', created_at: '2026-12-18T10:02:00Z', author_session_id: 'cse_x', body: 'Second, from Claude', reply_count: '2' },
  { id: 'cmsg_1', created_at: '2026-12-18T10:00:00Z', body: 'First, from you', reply_count: '0' },
  { id: 'cmsg_2', created_at: '2026-12-18T10:01:00Z', body: '{"kind":"thread_started","thread_root_id":"cmsg_1"}' },
  { id: 'cmsg_1', created_at: '2026-12-18T10:00:00Z', body: 'First, from you' },
] };
const chat = timelineToMarkdown('A & B', [timeline, { data: [] }]);
assert.ok(chat.indexOf('First, from you') < chat.indexOf('Second, from Claude'), 'oldest first');
assert.equal((chat.match(/First, from you/g) || []).length, 1, 'a row on two pages is shown once');
assert.match(chat, /## You/);
assert.match(chat, /## Claude/);
assert.match(chat, /_2026-12-18 10:01 UTC: thread started_/);
assert.match(chat, /_2 replies in a thread_/);
assert.match(timelineToMarkdown('X', {}), /timeline was empty/);

// What started a session. Scheduled runs carry project config tags but are not project threads.
assert.equal(sessionKind({ origin: 'claude-in-hearth' }), 'project');
assert.equal(sessionKind({ created_for_hearth_channel_id: 'chan_1' }), 'project');
assert.equal(sessionKind({ origin: 'scheduled_trigger', tags: ['config:hearth-routine-fire'] }), 'scheduled');
assert.equal(sessionKind({ config: { origin: 'scheduled_trigger' } }), 'scheduled');
assert.equal(sessionKind({ tags: ['cowork-remote'] }), 'cowork');
assert.equal(sessionKind({ tags: ['config:session-created'] }), 'code');

console.log('render: thread, project chat, transcript and session kinds OK');
