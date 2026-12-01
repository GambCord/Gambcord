import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { TestD1 } from './d1-adapter.mjs';
import { token, environment, mockGoogle } from './fixtures.mjs';
import { verifyFirebaseToken, resetAuthCaches } from '../backend/src/auth.js';
import { reserveUsage, pacificDay, nextPacificReset, limitApi, limitSend, reserveFirestore, backendStatus, routeReservation } from '../backend/src/quota.js';
import { readSnapshot, writeSnapshot, resetFirestoreCaches } from '../backend/src/firestore.js';
import { decodeCursor, encodeCursor, jsonBody, timedFetch } from '../backend/src/common.js';

let google;
beforeEach(() => { resetAuthCaches(); resetFirestoreCaches(); google = mockGoogle(); });
afterEach(() => { google.restore(); });
const signedRequest = async (extra, uid = 'alice') => new Request('https://test.invalid/v1/bootstrap', { headers: { Authorization: 'Bearer ' + await token(uid, extra) } });

test('Firebase verification checks a real RSA signature and the project audience', async () => {
  const env = environment();
  assert.equal((await verifyFirebaseToken(await signedRequest({}), env)).sub, 'alice');
  await assert.rejects(verifyFirebaseToken(await signedRequest({ aud: 'another-project' }), env), error => error.status === 401);
  await assert.rejects(verifyFirebaseToken(await signedRequest({ iss: 'https://attacker.example' }), env), error => error.status === 401);
  const valid = await token();
  const pieces = valid.split('.');
  const forgedClaims = { ...JSON.parse(Buffer.from(pieces[1], 'base64url')), sub: 'victim' };
  pieces[1] = Buffer.from(JSON.stringify(forgedClaims)).toString('base64url');
  await assert.rejects(verifyFirebaseToken(new Request('https://test.invalid', { headers: { Authorization: 'Bearer ' + pieces.join('.') } }), env), error => error.status === 401);
  env.DB.close();
});

test('Expired, unsigned, unverified and missing tokens fail closed', async () => {
  const env = environment();
  await assert.rejects(verifyFirebaseToken(await signedRequest({ exp: 1 }), env), error => error.status === 401);
  await assert.rejects(verifyFirebaseToken(await signedRequest({ email_verified: false }), env), error => error.status === 403);
  await assert.rejects(verifyFirebaseToken(new Request('https://test.invalid'), env), error => error.status === 401);
  const unsigned = Buffer.from(JSON.stringify({ alg: 'none', kid: 'donutcord-test-key' })).toString('base64url') + '.e30.';
  await assert.rejects(verifyFirebaseToken(new Request('https://test.invalid', { headers: { Authorization: 'Bearer ' + unsigned } }), env), error => error.status === 401);
  assert.equal(google.firestoreCalls().length, 0);
  env.DB.close();
});

test('Atomic reservations never overspend a shared daily budget under concurrent calls', async () => {
  const db = new TestD1();
  const outcomes = await Promise.all(Array.from({ length: 100 }, () => reserveUsage(db, 'test', '2026-11-30', { reads: 1 }, { reads: 25 })));
  assert.equal(outcomes.filter(Boolean).length, 25);
  assert.equal((await db.prepare("SELECT reads FROM daily_usage WHERE scope='test'").first()).reads, 25);
  assert.equal(await reserveUsage(db, 'zero', '2026-11-30', { reads: 1 }, { reads: 0 }), null);
  db.close();
});

test('Firestore day and reset handle Pacific daylight saving boundaries', () => {
  assert.equal(pacificDay(Date.parse('2026-11-30T07:59:59.000Z')), '2026-11-29');
  assert.equal(pacificDay(Date.parse('2026-11-30T08:00:00.000Z')), '2026-11-30');
  assert.equal(nextPacificReset(Date.parse('2026-03-08T08:00:00.000Z')), Date.parse('2026-03-09T07:00:00.000Z'));
  assert.equal(nextPacificReset(Date.parse('2026-11-01T07:00:00.000Z')), Date.parse('2026-11-02T08:00:00.000Z'));
});

test('Sending is enforced server-side across clients and respects two-second cooldown', async () => {
  const env = environment();
  const now = Date.parse('2026-11-30T10:00:10Z');
  await limitApi(env, 'alice', 'POST', '/v1/channels/test/messages', now);
  const sends = await Promise.allSettled([limitSend(env, 'alice', now), limitSend(env, 'alice', now)]);
  assert.equal(sends.filter(s => s.status === 'fulfilled').length, 1);
  assert.equal(sends.find(s => s.status === 'rejected').reason.status, 429);
  await assert.rejects(limitSend(env, 'alice', now + 1999), error => error.status === 429);
  await limitSend(env, 'alice', now + 2000);
  env.DB.close();
});

test('Per-minute and daily message ceilings do not reset just by waiting two seconds', async () => {
  const env = environment();
  const now = Date.parse('2026-11-30T10:00:00Z');
  await limitApi(env, 'alice', 'POST', '/v1/channels/test/messages', now);
  for (let i = 0; i < 10; i++) await limitSend(env, 'alice', now + i * 2000);
  await assert.rejects(limitSend(env, 'alice', now + 22000), error => error.status === 429 && error.retryAfter > 2);
  await env.DB.prepare('UPDATE user_limits SET send_day_count=150').run();
  await assert.rejects(limitSend(env, 'alice', now + 61000), error => error.status === 429 && error.retryAfter > 60);
  await limitSend(env, 'alice', now + 86400000);
  env.DB.close();
});

test('Shared API guard stops requests even when a caller changes account', async () => {
  const env = environment({ MAX_API_REQUESTS_PER_DAY: '2' });
  await limitApi(env, 'alice', 'GET', '/v1/status');
  await limitApi(env, 'bob', 'GET', '/v1/status');
  await assert.rejects(limitApi(env, 'charlie', 'GET', '/v1/status'), error => error.status === 503 && error.code === 'daily_safety_limit');
  env.DB.close();
});

test('Requests rejected by the per-user rate limit do not consume the global accepted-request budget', async () => {
  const env = environment();
  const now = Date.parse('2026-11-30T10:00:00Z');
  for (let i = 0; i < 60; i++) await limitApi(env, 'alice', 'GET', '/v1/status', now);
  for (let i = 0; i < 10; i++) await assert.rejects(limitApi(env, 'alice', 'GET', '/v1/status', now), error => error.status === 429);
  assert.equal((await env.DB.prepare("SELECT requests FROM daily_usage WHERE scope='app'").first()).requests, 60);
  env.DB.close();
});

test('Trailing slashes do not under-reserve expensive metadata routes', () => {
  assert.deepEqual(routeReservation('GET', '/v1/bootstrap/'), routeReservation('GET', '/v1/bootstrap'));
  assert.deepEqual(routeReservation('POST', '/v1/servers/'), routeReservation('POST', '/v1/servers'));
  assert.ok(routeReservation('GET', '/v1/bootstrap/').reads >= 1200);
});

test('Daily Firestore guard stops before performing a network read', async () => {
  const env = environment({ FIRESTORE_READ_LIMIT: '2' });
  await readSnapshot(env, 'missing-channel');
  await readSnapshot(env, 'missing-channel');
  const blocked = await readSnapshot(env, 'missing-channel');
  assert.equal(blocked.ok, false);
  assert.equal(google.firestoreCalls().length, 2);
  assert.equal((await backendStatus(env)).mode, 'backup');
  env.DB.close();
});

test('Quota failure trips a shared circuit breaker and does not retry Firebase on each poll', async () => {
  const env = environment(); google.firestoreStatus = 429;
  const first = await readSnapshot(env, 'channel');
  assert.equal(first.ok, false);
  google.firestoreStatus = 200;
  const again = await readSnapshot(env, 'channel');
  assert.equal(again.ok, false);
  assert.equal(google.firestoreCalls().length, 1);
  assert.equal((await backendStatus(env)).mode, 'backup');
  env.DB.close();
});

test('Reaching either Firestore budget stops both reads and writes', async () => {
  const env = environment({ FIRESTORE_READ_LIMIT: '1' });
  assert.ok(await reserveFirestore(env, { reads: 1 }));
  assert.equal(await reserveFirestore(env, { writes: 1 }), null);
  env.DB.close();
});

test('Snapshot round-trip preserves message contents and its revision', async () => {
  const env = environment();
  const payload = { messages: [{ id: 'message1', body: 'hello 🍩 <script>not code</script>' }], nextCursor: null };
  assert.equal((await writeSnapshot(env, 'channel', 7, payload)).ok, true);
  const snapshot = await readSnapshot(env, 'channel');
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.revision, 7);
  assert.deepEqual(snapshot.messages, payload.messages);
  env.DB.close();
});

test('Cursor validation handles equal timestamps without accepting malformed cursors', () => {
  const item = { id: 'ordered-id', created_at: 123456 };
  assert.deepEqual(decodeCursor(encodeCursor(item)), { createdAt: 123456, id: item.id });
  assert.throws(() => decodeCursor('not a cursor'), error => error.status === 400);
  assert.throws(() => decodeCursor(Buffer.from('["bad",null]').toString('base64url')), error => error.status === 400);
});

test('Oversized streamed JSON is rejected even without a Content-Length header', async () => {
  const request = new Request('https://test.invalid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'a'.repeat(20000) }) });
  await assert.rejects(jsonBody(request), error => error.status === 413);
  await assert.rejects(jsonBody(new Request('https://test.invalid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' })), error => error.status === 400);
});

test('Upstream timeout also covers a body that stalls after its headers arrive', async () => {
  const prior = globalThis.fetch;
  globalThis.fetch = async (_url, { signal }) => new Response(new ReadableStream({
    start(controller) { signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true }); }
  }), { status: 200 });
  try { await assert.rejects(timedFetch('https://example.test/stalled', {}, 15), error => error.name === 'AbortError'); }
  finally { globalThis.fetch = prior; }
});
