// ZIP writer that streams to a sink, so the archive never has to fit in memory.
//
// Sinks:
//   BlobSink    keeps each entry as its own Blob (Chrome spills Blobs to disk) and returns one Blob.
//   StreamSink  writes to a FileSystemWritableFileStream (a file the user picked, or an OPFS file).
//
// Features: deflate through CompressionStream, UTF-8 names, case-insensitive name de-duplication,
// ZIP64 when the archive passes 4 GB or 65,535 entries, and streamed entries (addStream) whose
// header is patched afterwards on seekable sinks. A single entry must stay under 4 GB.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

// crc32(bytes) for a whole buffer, or crc32(bytes, previous) to continue a running checksum.
export function crc32(bytes, prev = 0) {
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Formats that are already compressed: deflating them again wastes time for no gain.
const STORE_EXT = /\.(zip|gz|tgz|bz2|xz|7z|rar|zst|png|jpe?g|gif|webp|avif|heic|mp[34]|m4[av]|mov|webm|ogg|flac|pdf|docx|xlsx|pptx|skill|woff2?)$/i;

const U32 = 0xffffffff;
const enc = new TextEncoder();

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function dosDateTime(d) {
  if (!(d instanceof Date) || isNaN(d)) d = new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export class BlobSink {
  constructor() { this.parts = []; this.seekable = false; }
  async write(chunks) { this.parts.push(new Blob(chunks)); }
  async close() { const b = new Blob(this.parts, { type: 'application/zip' }); this.parts = []; return b; }
  async abort() { this.parts = []; }
}

export class StreamSink {
  // writable: FileSystemWritableFileStream
  constructor(writable) { this.w = writable; this.seekable = true; }
  async write(chunks) { await this.w.write(chunks.length === 1 ? chunks[0] : new Blob(chunks)); }
  async writeAt(position, data, end) { await this.w.write({ type: 'write', position, data }); await this.w.seek(end); }
  async truncate(size) { await this.w.truncate(size); await this.w.seek(size); }
  async close() { await this.w.close(); return null; }
  async abort() { try { await this.w.abort(); } catch { /* already closed */ } }
}

function localHeader({ nameBytes, method, time, date, crc, csize, usize }) {
  const h = new DataView(new ArrayBuffer(30));
  h.setUint32(0, 0x04034b50, true);
  h.setUint16(4, 20, true);          // version needed
  h.setUint16(6, 0x0800, true);      // UTF-8 names
  h.setUint16(8, method, true);
  h.setUint16(10, time, true);
  h.setUint16(12, date, true);
  h.setUint32(14, crc, true);
  h.setUint32(18, csize, true);
  h.setUint32(22, usize, true);
  h.setUint16(26, nameBytes.length, true);
  h.setUint16(28, 0, true);
  return new Uint8Array(h.buffer);
}

export class ZipWriter {
  constructor(sink = new BlobSink()) {
    this.sink = sink;
    this.entries = [];
    this.offset = 0;
    this.names = new Set();
    this.rawBytes = 0;
    this.queue = Promise.resolve();
  }

  get count() { return this.entries.length; }
  get size() { return this.offset; }

  // Returns a name that is not used yet, adding -1, -2 ... before the extension when needed.
  uniqueName(name) {
    let n = name;
    let i = 1;
    while (this.names.has(n.toLowerCase())) n = name.replace(/(\.[^./]*)?$/, `-${i++}$1`);
    return n;
  }

  reserve(name) {
    const n = this.uniqueName(name);
    this.names.add(n.toLowerCase());
    return n;
  }

  // Writes are serialised: entries may be prepared concurrently but land one after another.
  _locked(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // data: string | Uint8Array | ArrayBuffer. Returns the name actually used.
  async add(name, data, { date = new Date(), compress = true } = {}) {
    const finalName = this.reserve(name);
    const bytes = typeof data === 'string' ? enc.encode(data)
      : data instanceof Uint8Array ? data
      : new Uint8Array(data);
    if (bytes.length >= U32) { this.names.delete(finalName.toLowerCase()); throw new Error(`file is 4 GB or larger, which this zip writer does not support: ${name}`); }
    const nameBytes = enc.encode(finalName);
    const crc = crc32(bytes);
    let payload = bytes;
    let method = 0;
    if (compress && bytes.length > 128 && !STORE_EXT.test(finalName)) {
      const deflated = await deflateRaw(bytes);
      if (deflated.length < bytes.length) { payload = deflated; method = 8; }
    }
    const { time, date: dosDate } = dosDateTime(date);
    const meta = { nameBytes, method, time, date: dosDate, crc, csize: payload.length, usize: bytes.length };
    await this._locked(async () => {
      await this.sink.write([localHeader(meta), nameBytes, payload]);
      this.entries.push({ ...meta, offset: this.offset });
      this.offset += 30 + nameBytes.length + payload.length;
      this.rawBytes += bytes.length;
    });
    return finalName;
  }

  // Stores a ReadableStream of bytes without holding it in memory (seekable sinks only; other sinks
  // buffer it). onChunk(n) reports bytes as they are written. Returns the name actually used.
  async addStream(name, stream, { date = new Date(), onChunk } = {}) {
    if (!this.sink.seekable) {
      const buf = new Uint8Array(await new Response(stream).arrayBuffer());
      if (onChunk) onChunk(buf.length);
      return this.add(name, buf, { date, compress: false });
    }
    const finalName = this.reserve(name);
    const nameBytes = enc.encode(finalName);
    const { time, date: dosDate } = dosDateTime(date);
    const meta = { nameBytes, method: 0, time, date: dosDate, crc: 0, csize: 0, usize: 0 };
    await this._locked(async () => {
      const start = this.offset;
      const reader = stream.getReader();
      let crc = 0;
      let size = 0;
      try {
        await this.sink.write([localHeader(meta), nameBytes]);
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size >= U32) throw new Error(`file is 4 GB or larger, which this zip writer does not support: ${name}`);
          crc = crc32(value, crc);
          await this.sink.write([value]);
          if (onChunk) onChunk(value.length);
        }
        const end = start + 30 + nameBytes.length + size;
        const patch = new DataView(new ArrayBuffer(12));
        patch.setUint32(0, crc, true);
        patch.setUint32(4, size, true);
        patch.setUint32(8, size, true);
        await this.sink.writeAt(start + 14, new Uint8Array(patch.buffer), end);
        this.entries.push({ ...meta, crc, csize: size, usize: size, offset: start });
        this.offset = end;
        this.rawBytes += size;
      } catch (err) {
        // Roll the half-written entry back so the archive stays valid.
        try { reader.cancel().catch(() => {}); } catch { /* ignore */ }
        this.names.delete(finalName.toLowerCase());
        await this.sink.truncate(start);
        throw err;
      }
    });
    return finalName;
  }

  // Writes the central directory. Returns a Blob for BlobSink, null for stream sinks.
  async finish() {
    await this.queue;
    const central = [];
    let cdSize = 0;
    for (const e of this.entries) {
      const big = e.offset >= U32;
      const extra = big ? new DataView(new ArrayBuffer(12)) : null;
      if (extra) {
        extra.setUint16(0, 0x0001, true);
        extra.setUint16(2, 8, true);
        extra.setBigUint64(4, BigInt(e.offset), true);
      }
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, big ? 45 : 20, true);   // version made by
      c.setUint16(6, big ? 45 : 20, true);   // version needed
      c.setUint16(8, 0x0800, true);
      c.setUint16(10, e.method, true);
      c.setUint16(12, e.time, true);
      c.setUint16(14, e.date, true);
      c.setUint32(16, e.crc, true);
      c.setUint32(20, e.csize, true);
      c.setUint32(24, e.usize, true);
      c.setUint16(28, e.nameBytes.length, true);
      c.setUint16(30, extra ? 12 : 0, true);
      c.setUint32(42, big ? U32 : e.offset, true);
      central.push(new Uint8Array(c.buffer), e.nameBytes);
      cdSize += 46 + e.nameBytes.length;
      if (extra) { central.push(new Uint8Array(extra.buffer)); cdSize += 12; }
    }

    const count = this.entries.length;
    const cdOffset = this.offset;
    const needs64 = count >= 0xffff || cdOffset >= U32 || cdSize >= U32;
    const tail = [];
    if (needs64) {
      const z = new DataView(new ArrayBuffer(56));
      z.setUint32(0, 0x06064b50, true);
      z.setBigUint64(4, 44n, true);          // size of the rest of this record
      z.setUint16(12, 45, true);
      z.setUint16(14, 45, true);
      z.setBigUint64(24, BigInt(count), true);
      z.setBigUint64(32, BigInt(count), true);
      z.setBigUint64(40, BigInt(cdSize), true);
      z.setBigUint64(48, BigInt(cdOffset), true);
      const loc = new DataView(new ArrayBuffer(20));
      loc.setUint32(0, 0x07064b50, true);
      loc.setBigUint64(8, BigInt(cdOffset + cdSize), true);
      loc.setUint32(16, 1, true);
      tail.push(new Uint8Array(z.buffer), new Uint8Array(loc.buffer));
    }
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, Math.min(count, 0xffff), true);
    e.setUint16(10, Math.min(count, 0xffff), true);
    e.setUint32(12, Math.min(cdSize, U32), true);
    e.setUint32(16, Math.min(cdOffset, U32), true);
    tail.push(new Uint8Array(e.buffer));

    await this.sink.write([new Blob([...central, ...tail])]);
    this.offset = cdOffset + cdSize + tail.reduce((n, t) => n + t.length, 0);
    return this.sink.close();
  }
}
