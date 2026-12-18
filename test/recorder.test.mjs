// The request log keeps claude.ai's own API requests (address, status, headers) and leaves out
// sign-in details and other sites.   node test/recorder.test.mjs
import assert from 'node:assert/strict';

const listeners = [];
globalThis.location = { href: 'https://claude.ai/new', origin: 'https://claude.ai', pathname: '/new' };
globalThis.window = globalThis;
globalThis.addEventListener = (t, f) => { if (t === 'message') listeners.push(f); };
globalThis.removeEventListener = (t, f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); };
globalThis.postMessage = (data) => setTimeout(() => { for (const f of [...listeners]) f({ source: globalThis, data }); }, 0);
globalThis.fetch = async () => new Response('{}', { status: 404 });
globalThis.XMLHttpRequest = class { open() {} setRequestHeader() {} send() {} addEventListener() {} };

const { installRecorder, readRequestLog } = await import('../src/recorder.js');
installRecorder();
installRecorder(); // a second start does nothing
await fetch('/api/frame/artifacts?rel=all&org=o1', { headers: { 'anthropic-client-platform': 'web_claude_ai', Cookie: 'sessionKey=abc', 'x-csrf-token': 't' } });
await fetch('https://example.com/api/other');
await fetch('/images/logo.png');
const log = await readRequestLog();
assert.equal(log.requests.length, 1, 'only claude.ai API requests are kept');
const r = log.requests[0];
assert.equal(r.url, '/api/frame/artifacts?rel=all&org=o1');
assert.equal(r.status, 404);
assert.equal(r.headers['anthropic-client-platform'], 'web_claude_ai');
assert.equal(r.headers.cookie, '(left out)');
assert.equal(r.headers['x-csrf-token'], '(left out)');
assert.ok(!JSON.stringify(log).includes('sessionKey=abc'), 'sign-in values never reach the log');
console.log('recorder: request log keeps addresses, statuses and safe headers');
