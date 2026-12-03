import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/src/index.js';
import { resetAuthCaches } from '../backend/src/auth.js';
import { routeReservation } from '../backend/src/quota.js';
import { TENOR_LIMITS, normalizeTenorQuery, tenorPageUrl, parseTenorSearchHtml, validateTenorResult, fetchTenorSearch, searchTenor, resetTenorCaches } from '../backend/src/tenor.js';
import { environment, mockGoogle, call, token } from './fixtures.mjs';

// Small rendered-markup fixture from an ordinary public Tenor search-page GET
// on 2026-12-01. No page scripts, API configuration, cookies or keys are used.
const FIRST = { id: '10085537326577142213', title: 'a cat wearing a straw hat and holding a fishing rod in a boat', url: 'https://media.tenor.com/i_cGw1eSycUAAAAM/bydep1x-catonminecraft.gif', pageUrl: 'https://tenor.com/view/bydep1x-catonminecraft-%D0%BA%D1%80%D0%B5%D0%B0%D1%82%D0%BE%D1%80-%D0%B4%D0%B5%D0%BF%D0%B8%D0%BA%D1%81-gif-10085537326577142213', width: 180, height: 178 };
const ANCHOR = '<a href="/view/bydep1x-catonminecraft-креатор-депикс-gif-10085537326577142213"><div class="Meme"><picture><source type="video/mp4" srcset="https://media.tenor.com/i_cGw1eSycUAAAP1/bydep1x-catonminecraft.mp4 320w"><img src="https://media.tenor.com/i_cGw1eSycUAAAAM/bydep1x-catonminecraft.gif" width="180" height="178.36363636363637" alt="a cat wearing a straw hat and holding a fishing rod in a boat" loading="lazy"></picture></div><div class="overlay"></div></a>';
const HTML = '<!doctype html><div class="SearchPage"><div class="UniversalGifList"><figure class="UniversalGifListItem">' + ANCHOR + '</figure></div></div>';
let env, google, calls, respond, cacheBefore;
beforeEach(() => {
  resetAuthCaches(); resetTenorCaches(); google = mockGoogle(); env = environment(); calls = [];
  respond = () => new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const fallback = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input.href);
    if (url.hostname === 'tenor.com') { calls.push({ url, init }); return respond(url, init); }
    return fallback(input, init);
  };
  cacheBefore = globalThis.caches; delete globalThis.caches;
});
afterEach(() => { google.restore(); env.DB.close(); if (cacheBefore === undefined) delete globalThis.caches; else globalThis.caches = cacheBefore; });
const search = (query = 'minecraft', uid = 'alice', now = Date.now()) => searchTenor(new URL('https://donutcord-api.test/v1/gifs/tenor?q=' + encodeURIComponent(query)), env, { uid }, now);
const usage = scope => env.DB.sqlite.prepare('SELECT * FROM daily_usage WHERE scope=? ORDER BY period DESC').get(scope);

test('Tenor query normalization bounds text and cannot change the fetch origin or introduce URL parameters', () => {
  assert.equal(normalizeTenorQuery(null), 'gaming'); assert.equal(normalizeTenorQuery('   '), 'gaming');
  assert.equal(normalizeTenorQuery('  Minecraft   🎮 '), 'minecraft 🎮');
  assert.equal(normalizeTenorQuery('ＭＩＮＥＣＲＡＦＴ'), 'minecraft');
  assert.equal(normalizeTenorQuery('a'.repeat(80)).length, 80);
  for (const query of ['a'.repeat(81), '\u0000hello', '\ud800', 'hello\nworld', '\ufb03'.repeat(30)]) assert.throws(() => normalizeTenorQuery(query), e => e.status === 400);
  for (const query of ['https://evil.example/a?q=1#x', '../admin', '//evil.example', 'a%2f..%2fsecret', "' ; --", '🎮']) {
    const url = new URL(tenorPageUrl(query)); assert.equal(url.origin, 'https://tenor.com');
    assert.ok(url.pathname.startsWith('/search/')); assert.ok(url.pathname.endsWith('-gifs'));
    assert.equal(url.search, ''); assert.equal(url.hash, '');
  }
});

test('Rendered public HTML yields genuine GIF URL, source, long string ID and safe rounded dimensions', () => {
  assert.deepEqual(parseTenorSearchHtml(HTML), [FIRST]);
  assert.deepEqual(parseTenorSearchHtml(HTML + HTML), [FIRST]);
  const quoted = HTML.replace('a cat wearing a straw hat and holding a fishing rod in a boat', 'GG &amp; &quot;well played&quot; &#x1F3AE;');
  assert.equal(parseTenorSearchHtml(quoted)[0].title, 'GG & "well played" 🎮');
  assert.equal(parseTenorSearchHtml(HTML + '<script>' + ANCHOR.replace('10085537326577142213', '123') + '</script>').length, 1);
});

test('Search result validation rejects off-origin, unsafe, unrelated or malformed assets and never synthesizes media URLs', () => {
  for (const value of [
    { ...FIRST, url: 'https://media.tenor.com.evil.test/token/name.gif' },
    { ...FIRST, url: 'https://evil.test/token/name.gif' },
    { ...FIRST, url: 'https://media.tenor.com/token/name.mp4' },
    { ...FIRST, url: 'https://media.tenor.com/token/name.gif?secret=1' },
    { ...FIRST, url: 'https://user:secret@media.tenor.com/token/name.gif' },
    { ...FIRST, url: 'https://media.tenor.com/token/..%2fname.gif' },
    { ...FIRST, url: 'http://media.tenor.com/token/name.gif' },
    { ...FIRST, pageUrl: 'https://evil.test/view/name-' + FIRST.id },
    { ...FIRST, pageUrl: 'https://tenor.com/search/name-gifs' },
    { ...FIRST, pageUrl: 'https://tenor.com/view/name-17' },
    { ...FIRST, width: Infinity }, { ...FIRST, height: 0 }, { ...FIRST, width: 9999 },
    { ...FIRST, id: 'bad-id' }
  ]) assert.equal(validateTenorResult(value), null, JSON.stringify(value));
  const hostile = HTML.replaceAll('https://media.tenor.com/', 'https://attacker.test/');
  assert.throws(() => parseTenorSearchHtml(hostile), /unavailable|changed/);
  assert.equal(parseTenorSearchHtml('<script>' + hostile + '</script>' + HTML).length, 1);
  const many = Array.from({ length: 40 }, (_, i) => ANCHOR.replaceAll(FIRST.id, String(i + 1)).replaceAll('i_cGw1eSycUAAAAM', 'sample' + i)).join('');
  assert.equal(parseTenorSearchHtml(many).length, 24);
});

test('A known empty result gallery is distinct from an access challenge, format change or oversized response', () => {
  assert.deepEqual(parseTenorSearchHtml('<div class="UniversalGifList"><div class="column"></div></div>'), []);
  for (const html of ['<h1>Access denied</h1>', '<form>Please verify that you are human</form>', '<div class="UniversalGifList"><figure class="UniversalGifListItem">changed</figure></div>']) assert.throws(() => parseTenorSearchHtml(html), /unavailable|changed/);
  assert.throws(() => parseTenorSearchHtml('x'.repeat(TENOR_LIMITS.maxBytes + 1)), /size/);
});

test('Authenticated route returns live public search results without a Firestore database request or forwarded credentials', async () => {
  const result = await call(worker, env, '/v1/gifs/tenor?q=Minecraft');
  assert.equal(result.status, 200, JSON.stringify(result.data)); assert.deepEqual(result.data.results, [FIRST]);
  assert.equal(result.data.provider, 'tenor'); assert.equal(result.data.source, 'public-page'); assert.equal(result.data.cached, false); assert.equal(result.data.stale, false);
  assert.equal(calls.length, 1); assert.equal(calls[0].url.href, 'https://tenor.com/search/minecraft-gifs');
  assert.equal(calls[0].init.redirect, 'manual'); assert.equal(calls[0].init.headers, undefined);
  assert.equal(google.firestoreCalls().length, 0); assert.equal(usage('tenor-fetches').requests, 1);
  assert.deepEqual(routeReservation('GET', '/v1/gifs/tenor/'), { reads: 100, writes: 32 });
});

test('Missing, unverified, disabled, wrong-origin and invalid-query requests cannot reach Tenor', async () => {
  assert.equal((await call(worker, env, '/v1/gifs/tenor', { noAuth: true })).status, 401);
  assert.equal((await call(worker, env, '/v1/gifs/tenor', { bearer: await token('alice', { email_verified: false }) })).status, 403);
  assert.equal((await call(worker, env, '/v1/gifs/tenor', { headers: { Origin: 'https://attacker.example' } })).status, 403);
  await call(worker, env, '/v1/bootstrap'); env.DB.sqlite.prepare("UPDATE users SET disabled=1 WHERE uid='alice'").run();
  assert.equal((await call(worker, env, '/v1/gifs/tenor')).status, 403);
  env.DB.sqlite.prepare("UPDATE users SET disabled=0 WHERE uid='alice'").run();
  assert.equal((await call(worker, env, '/v1/gifs/tenor?q=' + 'a'.repeat(81))).status, 400);
  assert.equal((await call(worker, env, '/v1/gifs/tenor?q=one&q=two')).status, 400);
  env.TENOR_SEARCH_ENABLED = 'false'; assert.equal((await call(worker, env, '/v1/gifs/tenor')).data.error.code, 'gif_search_disabled');
  assert.equal(calls.length, 0);
});

test('Cached searches retain durable per-minute, daily and shared search caps with fixed minute-row storage', async () => {
  const now = Math.floor(Date.now() / 60000) * 60000 + 1000;
  for (let i = 0; i < 8; i++) await search('minecraft', 'alice', now);
  await assert.rejects(search('minecraft', 'alice', now), e => e.status === 429 && e.code === 'gif_rate_limited');
  assert.equal(calls.length, 1); assert.equal(usage('tenor-user-alice').requests, 8);
  assert.equal(usage('tenor-searches').requests, 8);
  await search('minecraft', 'alice', now + 60000);
  assert.equal(usage('tenor-minute-alice').requests, 1);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM daily_usage WHERE scope='tenor-minute-alice'").get().n, 1);
  env.DB.sqlite.prepare("UPDATE daily_usage SET requests=100 WHERE scope='tenor-user-alice'").run();
  await assert.rejects(search('minecraft', 'alice', now + 120000), e => e.status === 429 && e.code === 'gif_daily_limit');
  env.TENOR_SEARCHES_PER_DAY = '8';
  await assert.rejects(search('minecraft', 'bob', now), e => e.status === 429 && e.code === 'gif_daily_limit');
  assert.equal(calls.length, 1);
});

test('Concurrent cache misses across accounts cannot overspend the shared upstream ceiling', async () => {
  env.TENOR_FETCHES_PER_DAY = '3';
  const outcomes = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => search('game' + i, 'player' + i)));
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 3);
  assert.equal(calls.length, 3); assert.equal(usage('tenor-fetches').requests, 3);
  assert.ok(outcomes.filter(r => r.status === 'rejected').every(r => r.reason.status === 503));
});

test('Simultaneous identical searches coalesce and fresh metadata avoids another upstream request', async () => {
  let finish; respond = () => new Promise(resolve => { finish = () => resolve(new Response(HTML, { headers: { 'content-type': 'text/html' } })); });
  const first = search('minecraft', 'alice'), second = search('minecraft', 'bob');
  for (let i = 0; !finish && i < 20; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1); finish();
  const results = await Promise.all([first, second]); assert.equal(results.filter(r => r.cached).length, 1);
  const cached = await search('minecraft', 'charlie'); assert.equal(cached.cached, true); assert.equal(cached.stale, false);
  assert.equal(calls.length, 1); assert.equal(usage('tenor-fetches').requests, 1);
});

test('Cloudflare cache can reuse public metadata after an isolate reset and rejects poisoned entries', async () => {
  const map = new Map(); globalThis.caches = { default: { async put(key, response) { map.set(String(key), await response.text()); }, async match(key) { const value = map.get(String(key)); return value ? new Response(value) : undefined; } } };
  await search(); assert.equal(map.size, 1); resetTenorCaches();
  const next = await search('minecraft', 'bob'); assert.equal(next.cached, true); assert.equal(calls.length, 1);
  resetTenorCaches(); const key = [...map.keys()][0], record = JSON.parse(map.get(key)); record.results[0].url = 'https://evil.test/pixel.gif'; map.set(key, JSON.stringify(record));
  const safe = await search('minecraft', 'charlie'); assert.equal(safe.cached, false); assert.equal(safe.results[0].url, FIRST.url); assert.equal(calls.length, 2);
});

test('Blocked upstream responses are not followed or retried and trigger a shared cooldown across isolates', async () => {
  respond = () => new Response('Do not fetch this redirect', { status: 302, headers: { location: 'https://evil.test/private', 'content-type': 'text/html' } });
  const first = await call(worker, env, '/v1/gifs/tenor?q=minecraft');
  assert.equal(first.status, 503); assert.equal(first.headers.get('retry-after'), '60');
  resetTenorCaches(); const next = await call(worker, env, '/v1/gifs/tenor?q=another', { uid: 'bob' });
  assert.equal(next.status, 503); assert.equal(calls.length, 1); assert.equal(usage('tenor-fetches').requests, 1);
  assert.ok(usage('tenor-fetches').blocked_until > Date.now());
});

test('Provider Retry-After is respected and a failed request still consumes its upstream allowance', async () => {
  respond = () => new Response('Wait', { status: 429, headers: { 'content-type': 'text/html', 'retry-after': '300' } });
  const first = await call(worker, env, '/v1/gifs/tenor?q=minecraft');
  assert.equal(first.status, 503); assert.equal(first.headers.get('retry-after'), '300');
  assert.equal(usage('tenor-fetches').requests, 1); assert.ok(usage('tenor-fetches').blocked_until > Date.now() + 298000);
});

test('Good metadata survives a failure or exhausted upstream budget for at most 24 hours', async () => {
  const now = Date.now(); await search('minecraft', 'alice', now);
  respond = () => new Response('Denied', { status: 403, headers: { 'content-type': 'text/html' } });
  const stale = await search('minecraft', 'bob', now + TENOR_LIMITS.freshMs + 1);
  assert.equal(stale.cached, true); assert.equal(stale.stale, true); assert.deepEqual(stale.results, [FIRST]);
  env.TENOR_FETCHES_PER_DAY = '1';
  const capped = await search('minecraft', 'charlie', now + TENOR_LIMITS.freshMs + 2);
  assert.equal(capped.stale, true); assert.equal(calls.length, 2);
  await assert.rejects(search('minecraft', 'eve', now + TENOR_LIMITS.staleMs + 1), e => e.status === 503);
});

test('Live response streaming has a byte limit and a deadline that covers a stalled body', async () => {
  respond = () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(TENOR_LIMITS.maxBytes)); c.enqueue(new Uint8Array(1)); c.close(); } }), { headers: { 'content-type': 'text/html' } });
  await assert.rejects(fetchTenorSearch('minecraft'), /size/);
  respond = (_url, { signal }) => new Response(new ReadableStream({ start(c) { signal.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')), { once: true }); } }), { headers: { 'content-type': 'text/html' } });
  await assert.rejects(fetchTenorSearch('minecraft', 15), e => e.name === 'AbortError');
});
