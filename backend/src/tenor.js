import { fail, integerSetting } from './common.js';
import { reserveUsage, utcDay } from './quota.js';

// Tenor's developer API was retired in June 2026. This optional integration
// reads the same public search-page HTML that an ordinary unauthenticated GET
// receives. It is not an official API: markup changes or access denial must
// stop live search. Never use page keys, private endpoints, cookies or retries
// that attempt to get around such a denial.
export const TENOR_LIMITS = Object.freeze({
  queryLength: 80, results: 24, userPerMinute: 8, userPerDay: 100,
  searchesPerDay: 2000, fetchesPerDay: 500, freshMs: 15 * 60000,
  staleMs: 24 * 3600000, entries: 128, timeoutMs: 6000,
  maxBytes: 512 * 1024, cooldownSeconds: 60
});
let runtimes = new WeakMap();
export function resetTenorCaches() { runtimes = new WeakMap(); }
function runtime(env) {
  let state = runtimes.get(env.DB);
  if (!state) { state = { entries: new Map(), pending: new Map() }; runtimes.set(env.DB, state); }
  return state;
}
function resetSeconds(now) { return Math.max(1, Math.ceil((Date.parse(utcDay(now) + 'T00:00:00Z') + 86400000 - now) / 1000)); }
export function normalizeTenorQuery(value) {
  if (value == null) return 'gaming';
  if (typeof value !== 'string' || value.length > TENOR_LIMITS.queryLength || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')))
    fail(400, 'invalid_gif_query', 'Use at most 80 characters for your GIF search.');
  const query = value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
  if (query.length > TENOR_LIMITS.queryLength) fail(400, 'invalid_gif_query', 'Use at most 80 characters for your GIF search.');
  return query || 'gaming';
}
export function tenorPageUrl(query) {
  return 'https://tenor.com/search/' + encodeURIComponent(normalizeTenorQuery(query).replace(/ /g, '-')) + '-gifs';
}
function decodeEntities(text) {
  return String(text).replace(/&(?:amp|quot|apos|lt|gt|#\d{1,7}|#x[0-9a-f]{1,6});/gi, item => {
    const name = item.slice(1, -1).toLowerCase();
    const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
    if (named[name]) return named[name];
    const point = name.startsWith('#x') ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\uFFFD';
  });
}
function attributes(text) {
  const result = Object.create(null);
  for (const match of text.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = match[1].toLowerCase();
    if (!(name in result)) result[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return result;
}
function safeUrl(value, media) {
  if (typeof value !== 'string' || value.length > 600 || /[\u0000-\u0020\u007f\\]/u.test(value)) return null;
  let url; try { url = new URL(value, 'https://tenor.com'); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return null;
  if (media) {
    if (url.hostname !== 'media.tenor.com' || !/^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_%.-]+\.gif$/i.test(url.pathname) || /%(?:2f|5c|00)/i.test(url.pathname)) return null;
  } else if (url.hostname !== 'tenor.com' || !/^\/view\/(?:[A-Za-z0-9_%.-]+-)?[0-9]{1,30}$/.test(url.pathname) || /%(?:2f|5c|00)/i.test(url.pathname)) return null;
  return url.href.length <= 600 ? url : null;
}
export function validateTenorResult(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !/^[0-9]{1,30}$/.test(value.id)) return null;
  const image = safeUrl(value.url, true), page = safeUrl(value.pageUrl, false);
  if (!image || !page || !page.pathname.endsWith('-' + value.id) && page.pathname !== '/view/' + value.id) return null;
  if (typeof value.title !== 'string') return null;
  const title = value.title.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160) || 'Tenor GIF';
  const width = Math.round(Number(value.width)), height = Math.round(Number(value.height));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || width > 4096 || height < 1 || height > 4096) return null;
  return { id: String(value.id), title, url: image.href, pageUrl: page.href, width, height };
}
export function parseTenorSearchHtml(html) {
  if (typeof html !== 'string' || new TextEncoder().encode(html).length > TENOR_LIMITS.maxBytes) throw new Error('Tenor search page exceeds its size bound');
  // Only visible anchor/image markup is considered, never executable scripts,
  // embedded API configuration or arbitrary URLs elsewhere on the page.
  const markup = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const results = [], seen = new Set();
  for (const anchor of markup.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const page = safeUrl(attributes(anchor[1]).href, false);
    if (!page) continue;
    const id = /(?:-|\/)([0-9]{1,30})$/.exec(page.pathname)?.[1];
    const img = /<img\b([^>]*)>/i.exec(anchor[2]);
    if (!img || !id || seen.has(id)) continue;
    const attrs = attributes(img[1]);
    const result = validateTenorResult({ id, title: attrs.alt || 'Tenor GIF', pageUrl: page.href, url: attrs.src, width: attrs.width, height: attrs.height });
    if (!result || seen.has(result.url)) continue;
    seen.add(id); seen.add(result.url); results.push(result);
    if (results.length === TENOR_LIMITS.results) break;
  }
  if (results.length) return results;
  // A recognized empty gallery is a valid zero-result search. A challenge page,
  // a missing gallery or changed result markup is an unavailable provider.
  if (/\bclass\s*=\s*["'][^"']*\bUniversalGifList\b[^"']*["']/i.test(markup) && !/\bUniversalGifListItem\b/.test(markup)) return [];
  throw new Error('Tenor search markup is unavailable or has changed');
}

async function readBounded(response, maxBytes, signal) {
  if (Number(response.headers.get('content-length') || 0) > maxBytes) { await response.body?.cancel(); throw new Error('Tenor response exceeds its size bound'); }
  const reader = response.body?.getReader(), chunks = []; let size = 0;
  if (reader) for (;;) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new Error('Tenor response exceeds its size bound'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let position = 0;
  for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}
function providerRetryAfter(header, now) {
  const seconds = /^\d{1,8}$/.test(header || '') ? Number(header) : (Date.parse(header) - now) / 1000;
  return Number.isFinite(seconds) ? Math.max(TENOR_LIMITS.cooldownSeconds, Math.min(86400, Math.ceil(seconds))) : TENOR_LIMITS.cooldownSeconds;
}
export async function fetchTenorSearch(query, timeoutMs = TENOR_LIMITS.timeoutMs) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // No caller headers, identity, Authorization, Cookie or user-agent override.
    const response = await fetch(tenorPageUrl(query), { redirect: 'manual', signal: controller.signal });
    if (response.status !== 200 || !(response.headers.get('content-type') || '').toLowerCase().startsWith('text/html')) {
      const error = new Error('Tenor public search is unavailable');
      error.retryAfter = providerRetryAfter(response.headers.get('retry-after'), Date.now());
      await response.body?.cancel(); throw error;
    }
    return parseTenorSearchHtml(await readBounded(response, TENOR_LIMITS.maxBytes, controller.signal));
  } finally { clearTimeout(timer); }
}

async function limitSearch(env, uid, now) {
  const minute = Math.floor(now / 60000), nextMinute = Math.max(1, Math.ceil(((minute + 1) * 60000 - now) / 1000));
  // Reuse ONE fixed row per account, not a growing set of per-minute rows.
  const perMinute = await env.DB.prepare(`INSERT INTO daily_usage(scope,period,requests,reason) VALUES(?,'active',1,?)
    ON CONFLICT(scope,period) DO UPDATE SET requests=CASE WHEN daily_usage.reason=excluded.reason THEN daily_usage.requests+1 ELSE 1 END,reason=excluded.reason
    WHERE daily_usage.reason!=excluded.reason OR daily_usage.requests<? RETURNING requests`)
    .bind('tenor-minute-' + uid, String(minute), TENOR_LIMITS.userPerMinute).first();
  if (!perMinute) fail(429, 'gif_rate_limited', 'Please wait before searching for more GIFs. You can search 8 times per minute.', nextMinute);
  const perDay = await reserveUsage(env.DB, 'tenor-user-' + uid, utcDay(now), { requests: 1 }, { requests: TENOR_LIMITS.userPerDay }, now);
  if (!perDay) fail(429, 'gif_daily_limit', 'You have reached 100 GIF searches today. The saved gallery is still available.', resetSeconds(now));
  const app = await reserveUsage(env.DB, 'tenor-searches', utcDay(now), { requests: 1 }, { requests: integerSetting(env, 'TENOR_SEARCHES_PER_DAY', TENOR_LIMITS.searchesPerDay, 1, TENOR_LIMITS.searchesPerDay) }, now);
  if (!app) fail(429, 'gif_daily_limit', 'Live GIF search has reached its daily safety limit. The saved gallery is still available.', resetSeconds(now));
}
function putMemory(state, key, record, now) {
  for (const [oldKey, old] of state.entries) if (now - old.fetchedAt > TENOR_LIMITS.staleMs) state.entries.delete(oldKey);
  state.entries.delete(key); state.entries.set(key, record);
  while (state.entries.size > TENOR_LIMITS.entries) state.entries.delete(state.entries.keys().next().value);
}
function validatedRecord(record, query, now) {
  if (!record || record.version !== 1 || record.query !== query || !Number.isFinite(record.fetchedAt) || record.fetchedAt > now + 1000 || now - record.fetchedAt > TENOR_LIMITS.staleMs || !Array.isArray(record.results) || record.results.length > TENOR_LIMITS.results) return null;
  const results = record.results.map(validateTenorResult);
  return results.every(Boolean) ? { version: 1, query, fetchedAt: record.fetchedAt, results } : null;
}
function cachedResponse(record, cached, stale = false) {
  return { provider: 'tenor', source: 'public-page', query: record.query, results: record.results, cached, stale };
}
async function cacheRead(state, key, query, now) {
  let record = validatedRecord(state.entries.get(key), query, now);
  if (record) { putMemory(state, key, record, now); return record; }
  state.entries.delete(key);
  try {
    // Cloudflare's Cache API is per data center, not a global quota mechanism.
    const response = await globalThis.caches?.default?.match(key);
    if (response) record = validatedRecord(JSON.parse(await readBounded(response, 64 * 1024)), query, now);
  } catch { /* Edge cache is optional; durable rate guards still apply. */ }
  if (record) putMemory(state, key, record, now);
  return record;
}
async function cacheWrite(state, key, record, now) {
  putMemory(state, key, record, now);
  try { await globalThis.caches?.default?.put(key, Response.json(record, { headers: { 'cache-control': 'public, max-age=86400' } })); }
  catch { /* A cache failure must not discard a successful bounded search. */ }
}
async function fetchWithBudget(env, state, key, query, stale, now) {
  const period = utcDay(now), cap = integerSetting(env, 'TENOR_FETCHES_PER_DAY', TENOR_LIMITS.fetchesPerDay, 1, TENOR_LIMITS.fetchesPerDay);
  // This single SQL reservation is authoritative across accounts, isolates and
  // data centers. Cache misses and failed fetches both spend the same budget.
  const reserved = await reserveUsage(env.DB, 'tenor-fetches', period, { requests: 1 }, { requests: cap }, now);
  if (!reserved) {
    if (stale) return cachedResponse(stale, true, true);
    const current = await env.DB.prepare("SELECT requests,blocked_until FROM daily_usage WHERE scope='tenor-fetches' AND period=?").bind(period).first();
    const retryAfter = current?.requests >= cap ? resetSeconds(now) : Math.max(1, Math.ceil(((current?.blocked_until || now + 60000) - now) / 1000));
    fail(503, 'gif_search_unavailable', 'Live Tenor search is taking a break. The saved GIF gallery is available.', retryAfter);
  }
  let results; const startedAt = Date.now();
  try { results = await fetchTenorSearch(query); }
  catch (error) {
    const seconds = error.retryAfter || TENOR_LIMITS.cooldownSeconds;
    await env.DB.prepare(`UPDATE daily_usage SET blocked_until=MAX(blocked_until,?),reason='upstream unavailable'
      WHERE scope='tenor-fetches' AND period=?`).bind(now + Math.max(0, Date.now() - startedAt) + seconds * 1000, period).run();
    if (stale) return cachedResponse(stale, true, true);
    fail(503, 'gif_search_unavailable', 'Live Tenor search is unavailable right now. Try the saved GIF gallery or upload a GIF.', seconds);
  }
  const record = { version: 1, query, fetchedAt: now, results };
  await cacheWrite(state, key, record, now);
  return cachedResponse(record, false);
}
export async function searchTenor(url, env, user, now = Date.now()) {
  if (env.TENOR_SEARCH_ENABLED === 'false') fail(503, 'gif_search_disabled', 'Live GIF search is disabled. The saved GIF gallery is available.');
  if (url.searchParams.getAll('q').length > 1) fail(400, 'invalid_gif_query', 'Choose one GIF search query.');
  const query = normalizeTenorQuery(url.searchParams.get('q'));
  await limitSearch(env, user.uid, now);
  const state = runtime(env), key = url.origin + '/_gambcord/tenor-cache/v1/' + encodeURIComponent(query);
  const cached = await cacheRead(state, key, query, now);
  if (cached && now - cached.fetchedAt < TENOR_LIMITS.freshMs) return cachedResponse(cached, true);
  const existing = state.pending.get(key);
  if (existing) return { ...(await existing), cached: true };
  // The in-isolate concurrency cap only limits local resources; D1 above and
  // below remains the durable, cross-isolate authority for request budgets.
  if (state.pending.size >= 16) {
    if (cached) return cachedResponse(cached, true, true);
    fail(503, 'gif_search_busy', 'GIF search is busy. Please try again shortly.', 5);
  }
  const pending = fetchWithBudget(env, state, key, query, cached, now);
  state.pending.set(key, pending);
  try { return await pending; } finally { if (state.pending.get(key) === pending) state.pending.delete(key); }
}
