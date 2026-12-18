export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

// One safe file or folder name (works on Windows, macOS and Linux).
export function sanitize(name, max = 80) {
  let s = String(name ?? '').normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if ([...s].length > max) {
    const m = s.match(/(\.[A-Za-z0-9]{1,8})$/);
    const ext = m ? m[1] : '';
    s = [...s.slice(0, s.length - ext.length)].slice(0, max - ext.length).join('').trim() + ext;
  }
  s = s.replace(/[. ]+$/, '');
  if (!s) s = 'untitled';
  if (RESERVED.test(s.replace(/\.[^.]*$/, ''))) s = `_${s}`;
  return s;
}

// A relative path made of safe segments; drops empty, "." and ".." parts.
export function sanitizePath(p) {
  const parts = String(p ?? '').split('/').filter((x) => x && x !== '.' && x !== '..').map((x) => sanitize(x, 120));
  return parts.join('/') || 'untitled';
}

export const shortId = (id) => String(id ?? '').replace(/^[a-z]+_/, '').replace(/-/g, '').slice(0, 8);

export function fmtBytes(n) {
  if (n == null || isNaN(n)) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

export const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');
export const plural = (n, one, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`;

export function isoDay(iso) {
  const d = new Date(iso);
  return isNaN(d) ? 'undated' : d.toISOString().slice(0, 10);
}

export function toDate(iso) {
  const d = new Date(iso);
  return isNaN(d) ? new Date() : d;
}

// Runs fn over items with at most n running at once. Stops handing out work once shouldStop() is true.
export async function pool(items, n, fn, shouldStop = () => false) {
  let i = 0;
  const worker = async () => {
    while (i < items.length && !shouldStop()) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

export const json = (v) => JSON.stringify(v, null, 2);

export function errText(e) {
  if (!e) return 'unknown error';
  // The server's own short reason helps tell "not found" from "this request is not allowed".
  if (e.status) return `HTTP ${e.status}${e.detail ? `: ${String(e.detail).replace(/\s+/g, ' ').slice(0, 160)}` : ''}`;
  return String(e.message || e).slice(0, 300);
}
