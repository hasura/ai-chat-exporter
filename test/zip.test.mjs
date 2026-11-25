// node test/zip.test.mjs <outdir> [big]
import { writeFileSync, mkdirSync, openSync, writeSync, closeSync, ftruncateSync } from 'node:fs';
import { ZipWriter, BlobSink, crc32 } from '../src/zip.js';

const out = process.argv[2] || '/tmp/ziptest';
mkdirSync(out, { recursive: true });

// Same interface as StreamSink, backed by a file descriptor.
class FdSink {
  constructor(path) { this.fd = openSync(path, 'w'); this.seekable = true; this.pos = 0; }
  async write(chunks) {
    for (const c of chunks) {
      const b = c instanceof Blob ? new Uint8Array(await c.arrayBuffer()) : c;
      writeSync(this.fd, b, 0, b.length, this.pos); this.pos += b.length;
    }
  }
  async writeAt(position, data, end) { writeSync(this.fd, data, 0, data.length, position); this.pos = end; }
  async truncate(size) { ftruncateSync(this.fd, size); this.pos = size; }
  async close() { closeSync(this.fd); return null; }
  async abort() { closeSync(this.fd); }
}

if (crc32(new TextEncoder().encode('123456789')) !== 0xcbf43926) throw new Error('crc32 check value mismatch');
if (crc32(new TextEncoder().encode('6789'), crc32(new TextEncoder().encode('12345'))) !== 0xcbf43926) throw new Error('running crc32 mismatch');

const rnd = (n, seed = 1) => { const a = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; a[i] = x >>> 24; } return a; };
const streamOf = (bytes, chunk = 65536) => new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.subarray(i, i + chunk)); c.close(); } });
const failingStream = (bytes, failAfter) => { let sent = 0; return new ReadableStream({ pull(c) { if (sent >= failAfter) { c.error(new Error('network dropped')); return; } c.enqueue(bytes.subarray(sent, sent + 1000)); sent += 1000; } }); };

async function small(z) {
  // concurrent adds on purpose: the writer must serialise them
  const names = await Promise.all([
    z.add('readme.md', '# hello\n' + 'lorem ipsum dolor sit amet '.repeat(400)),
    z.add('chats/naïve café 日本語.json', JSON.stringify({ a: 'x'.repeat(5000) })),
    z.add('files/photo.png', rnd(70000)),
    z.add('dup.txt', 'one'),
    z.add('dup.txt', 'two'),
    z.add('DUP.txt', 'three'),
    z.add('empty.txt', ''),
    z.addStream('files/streamed.bin', streamOf(rnd(300000, 7))),
  ]);
  if (names[3] !== 'dup.txt' || names[4] !== 'dup-1.txt' || names[5] !== 'DUP-2.txt') throw new Error(`dedupe wrong: ${names}`);
  let failed = false;
  try { await z.addStream('files/broken.bin', failingStream(rnd(50000, 3), 20000)); } catch (e) { failed = e.message === 'network dropped'; }
  if (!failed) throw new Error('failing stream did not reject');
  await z.add('after-failure.txt', 'still a valid archive');
  await z.addStream('files/broken.bin', streamOf(rnd(1234, 9)));   // the name was released
  return z;
}

// 1a. BlobSink
{
  const z = await small(new ZipWriter(new BlobSink()));
  const blob = await z.finish();
  writeFileSync(`${out}/small-blob.zip`, Buffer.from(await blob.arrayBuffer()));
  if (blob.size !== z.size) throw new Error(`size mismatch ${blob.size} ${z.size}`);
  console.log('small-blob.zip entries', z.count, 'bytes', z.size);
}
// 1b. seekable sink
{
  const z = await small(new ZipWriter(new FdSink(`${out}/small-stream.zip`)));
  await z.finish();
  console.log('small-stream.zip entries', z.count, 'bytes', z.size);
}

// 2. zip64 by entry count (> 65535 entries)
{
  const z = new ZipWriter(new FdSink(`${out}/many.zip`));
  const N = 70000;
  for (let i = 0; i < N; i++) await z.add(`many/f${i}.txt`, `file ${i}`, { compress: false });
  await z.finish();
  console.log('many.zip entries', z.count);
}

// 3. zip64 by offset (> 4 GB), streamed to disk; mixes add() and addStream()
if (process.argv[3] === 'big') {
  const z = new ZipWriter(new FdSink(`${out}/big.zip`));
  const chunk = new Uint8Array(128 * 1024 * 1024);
  for (let i = 0; i < chunk.length; i += 4096) chunk[i] = i & 255;
  for (let i = 0; i < 33; i++) {
    if (i % 2) await z.add(`big/part${i}.bin`, chunk, { compress: false });
    else await z.addStream(`big/part${i}.bin`, streamOf(chunk, 8 * 1024 * 1024));
  }
  await z.add('big/last.txt', 'the entry past the 4 GB mark');
  await z.addStream('big/last-streamed.bin', streamOf(rnd(100000, 5)));
  await z.finish();
  console.log('big.zip entries', z.count, 'size', z.size);
}
