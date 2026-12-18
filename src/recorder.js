// Request log, to help find the addresses claude.ai's own pages use for data the export misses.
// installRecorder runs in the page itself (not in the extension's own copy of the page), so it sees
// the requests claude.ai makes. It keeps, in memory and only in this tab: the method, the address,
// the answer's status and the request's header names and values, leaving out anything that signs
// you in. No answer bodies. The panel asks for the log with a window message and saves it as a file.
export function installRecorder() {
  if (window.__aiceRecorder) return;
  const log = [];
  window.__aiceRecorder = log;
  const SECRET = /cookie|authorization|token|csrf|secret|key|session|signature/i;
  const keep = (url) => { try { const u = new URL(url, location.href); return u.origin === location.origin && /^\/(api|v1|edge-api)\//.test(u.pathname); } catch { return false; } };
  const clean = (headers) => {
    const out = {};
    try { new Headers(headers || {}).forEach((v, k) => { out[k] = SECRET.test(k) ? '(left out)' : v; }); } catch { /* ignore */ }
    return out;
  };
  const add = (e) => { log.push({ at: new Date().toISOString(), ...e }); if (log.length > 2000) log.shift(); };
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    const method = (init?.method || input?.method || 'GET').toUpperCase();
    const headers = clean(init?.headers || input?.headers);
    const p = origFetch.apply(this, arguments);
    if (keep(url)) p.then((r) => add({ via: 'fetch', method, url, status: r.status, headers }), (err) => add({ via: 'fetch', method, url, status: 0, error: String(err?.message || err), headers }));
    return p;
  };
  const X = XMLHttpRequest.prototype;
  const open = X.open, setH = X.setRequestHeader, send = X.send;
  X.open = function (method, url) { this.__aice = { method: String(method).toUpperCase(), url: String(url), headers: {} }; return open.apply(this, arguments); };
  X.setRequestHeader = function (k, v) { if (this.__aice) this.__aice.headers[String(k).toLowerCase()] = SECRET.test(k) ? '(left out)' : v; return setH.apply(this, arguments); };
  X.send = function () {
    const m = this.__aice;
    if (m && keep(m.url)) this.addEventListener('loadend', () => add({ via: 'xhr', ...m, status: this.status }));
    return send.apply(this, arguments);
  };
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.type !== 'aice-log-request') return;
    window.postMessage({ type: 'aice-log', entries: log.slice() }, location.origin);
  });
}

// From the panel: ask the page for its log. Requests made before the recorder started are still
// listed by the browser's own timing list, with their address and status only.
export function readRequestLog(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const timing = (performance.getEntriesByType?.('resource') || [])
      .filter((e) => { try { const u = new URL(e.name); return u.origin === location.origin && /^\/(api|v1|edge-api)\//.test(u.pathname); } catch { return false; } })
      .map((e) => ({ via: 'timing', url: e.name, status: e.responseStatus ?? null, at: new Date(performance.timeOrigin + e.startTime).toISOString() }));
    const done = (entries) => { window.removeEventListener('message', on); resolve({ saved_at: new Date().toISOString(), page: location.pathname, requests: entries, earlier: timing }); };
    const on = (ev) => { if (ev.source === window && ev.data?.type === 'aice-log') done(ev.data.entries || []); };
    window.addEventListener('message', on);
    window.postMessage({ type: 'aice-log-request' }, location.origin);
    setTimeout(() => done([]), timeoutMs);
  });
}
