// The client must refuse any address that is not on the site the panel runs on.
//   node test/api.test.mjs
import assert from 'node:assert/strict';

globalThis.location = { href: 'https://claude.ai/chat/abc', origin: 'https://claude.ai' };
const { Client, OutsideSiteError } = await import('../src/api.js');

const sent = [];
const client = new Client({ fetchImpl: async (url) => { sent.push(url); return new Response('{}', { status: 200 }); } });

const allowed = ['/api/organizations', 'https://claude.ai/api/account', 'api/relative'];
const refused = [
  'https://example.com/file.png',
  '//example.com/file.png',
  'http://claude.ai/api/account',
  'https://claude.ai.example.com/x',
  'https://claude.ai@example.com/x',
  'https://files.claude.ai/x',
  'data:text/plain,hi',
  'http://[bad',
];

for (const url of allowed) await client.fetch(url);
assert.deepEqual(sent, allowed);

for (const url of refused) {
  await assert.rejects(() => client.fetch(url), OutsideSiteError, url);
}
assert.deepEqual(sent, allowed, 'a refused address must not reach fetch');

console.log(`api guard: ${allowed.length} allowed, ${refused.length} refused, none of the refused were sent`);
