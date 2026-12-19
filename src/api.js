// Read-only client for claude.ai's own web API. It runs on claude.ai, so requests carry the
// signed-in session. Nothing here creates, edits or deletes anything: the POST endpoints used by
// the exporter (memory list, memory read, and a project's file list) only return data.
import { sleep } from './util.js';

export class ApiError extends Error {
  constructor(status, url, detail) {
    super(`HTTP ${status} for ${url}${detail ? `: ${detail}` : ''}`);
    this.name = 'ApiError';
    this.status = status;
    this.url = url;
    this.detail = detail;
  }
}

// Thrown instead of fetching when an address points away from the site the panel runs on.
export class OutsideSiteError extends Error {
  constructor() {
    super('the address is outside claude.ai, so it was not fetched');
    this.name = 'OutsideSiteError';
  }
}

// File records carry addresses supplied by the server. Requests stay on the site the panel runs
// on (claude.ai): an address on any other host is refused here, before anything is sent.
function onThisSite(url) {
  if (typeof location === 'undefined') return true;
  try { return new URL(url, location.href).origin === location.origin; } catch { return false; }
}

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);

export class Client {
  constructor({ concurrency = 4, signal, fetchImpl } = {}) {
    this.concurrency = concurrency;
    this.signal = signal;
    this.fetchImpl = fetchImpl || ((...a) => fetch(...a));
    this.active = 0;
    this.waiters = [];
    this.requests = 0;
    this.retries = 0;
    this.throttled = 0;
  }

  async _acquire() {
    if (this.active < this.concurrency) { this.active++; return; }
    await new Promise((resolve) => this.waiters.push(resolve));
  }

  _release() {
    const next = this.waiters.shift();
    if (next) next(); else this.active--;
  }

  // Resolves with an ok Response, or throws ApiError. Retries rate limits, server errors and
  // dropped connections with backoff, honouring Retry-After.
  async fetch(url, init = {}, { tries = 5 } = {}) {
    if (!onThisSite(url)) throw new OutsideSiteError();
    let lastErr;
    for (let attempt = 0; attempt < tries; attempt++) {
      if (this.signal?.aborted) throw this.signal.reason ?? new DOMException('Aborted', 'AbortError');
      await this._acquire();
      let res;
      try {
        this.requests++;
        res = await this.fetchImpl(url, { credentials: 'include', ...init, signal: this.signal });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        lastErr = err;
      } finally {
        this._release();
      }
      if (res) {
        if (res.ok) return res;
        let detail = '';
        try { detail = (await res.text()).slice(0, 200); } catch { /* ignore */ }
        lastErr = new ApiError(res.status, url, detail);
        if (!RETRY_STATUS.has(res.status)) throw lastErr;
        if (res.status === 429) this.throttled++;
        const ra = Number(res.headers.get('retry-after'));
        if (attempt < tries - 1) {
          this.retries++;
          await sleep(Math.min(60000, ra > 0 ? ra * 1000 : 1000 * 2 ** attempt) + Math.random() * 400, this.signal);
        }
        continue;
      }
      if (attempt < tries - 1) {
        this.retries++;
        await sleep(1000 * 2 ** attempt + Math.random() * 400, this.signal);
      }
    }
    throw lastErr;
  }

  async json(url, init) {
    const res = await this.fetch(url, init);
    return res.json();
  }

  // POST used only for read endpoints that take a JSON body.
  async read(url, body = {}) {
    return this.json(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }

  async bytes(url, init) {
    const res = await this.fetch(url, init);
    return new Uint8Array(await res.arrayBuffer());
  }
}

// Headers for the Claude Code on the web session endpoints.
export const codeHeaders = (org) => ({
  'anthropic-version': '2023-06-01',
  'anthropic-beta': 'ccr-byoc-2025-07-29',
  'anthropic-client-feature': 'ccr',
  'x-organization-uuid': org,
});

// Routines and scheduled tasks (/v1/code/triggers) answer only with their own beta flag as well.
export const triggerHeaders = (org) => ({ ...codeHeaders(org), 'anthropic-beta': 'ccr-byoc-2025-07-29,ccr-triggers-2026-01-30' });

// Claude Duet (claude.ai/duet) asks the same Claude Code endpoints, plus its own under /v1/code/aibo/,
// and names itself as its own app when it does (seen in claude.ai's own requests).
export const duetHeaders = (org) => ({ ...codeHeaders(org), 'anthropic-client-app': 'com.anthropic.aibo.web' });

export const orgBase = (org) => `/api/organizations/${org}`;

export const CHAT_QUERY = 'tree=True&rendering_mode=messages&render_all_tools=true&include_inline_comparison=true&renders_source_card=true';

// Pages through an offset/limit endpoint. pick(body) returns the page's array.
export async function pageAll(client, urlFor, pick, { limit = 100, max = 100000 } = {}) {
  const out = [];
  const seen = new Set();
  for (let offset = 0; offset < max; offset += limit) {
    const body = await client.json(urlFor(limit, offset));
    const items = pick(body) || [];
    let fresh = 0;
    for (const it of items) {
      const key = it?.uuid ?? it?.id ?? JSON.stringify(it);
      if (seen.has(key)) continue;
      seen.add(key); out.push(it); fresh++;
    }
    const more = body?.has_more ?? body?.pagination?.has_more;
    if (!items.length || !fresh || more === false || (more === undefined && items.length < limit)) break;
  }
  return out;
}
