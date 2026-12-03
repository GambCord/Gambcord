import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/src/index.js';
import { resetAuthCaches } from '../backend/src/auth.js';
import { resetFirestoreCaches } from '../backend/src/firestore.js';
import { limitRecovery, normalizeRecoveryEmail, rememberRecoveryEmail } from '../backend/src/recovery.js';
import { utcDay } from '../backend/src/quota.js';
import { environment, mockGoogle, call, token, origin } from './fixtures.mjs';

const HOUR = 3600000, DAY = 86400000, NOW = Date.parse('2026-11-30T10:00:00Z');
let env, google, provider;
beforeEach(() => {
  resetAuthCaches(); resetFirestoreCaches();
  env = environment({ FIREBASE_WEB_API_KEY: 'AIzaSy_TEST_RECOVERY_KEY', PUBLIC_APP_URL: origin + '/gambcord/' });
  google = mockGoogle(); provider = { calls: [], status: 200, networkError: false };
  const otherwise = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input.href);
    if (url.hostname !== 'identitytoolkit.googleapis.com') return otherwise(input, init);
    const payload = JSON.parse(init.body);
    provider.calls.push({ url, method: init.method, payload });
    if (provider.networkError) throw new Error('Simulated mail provider outage');
    return Response.json(provider.status === 200 ? { email: payload.email, oobCode: 'DO_NOT_EXPOSE_PROVIDER_RESPONSE' }
      : { error: { message: 'EMAIL_NOT_FOUND private-provider-diagnostic', email: payload.email } }, { status: provider.status });
  };
});
afterEach(() => { google.restore(); env.DB.close(); });

const accepted = response => { assert.equal(response.status, 202, JSON.stringify(response.data)); return response.data; };
const ok = response => { assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data; };
const errorIs = (status, code) => error => error.status === status && (!code || error.code === code);
const recover = (kind, email, options = {}) => call(worker, env, `/v1/recovery/${kind}`, {
  noAuth: true, method: 'POST', body: { email, ...options.body },
  headers: { 'CF-Connecting-IP': options.ip ?? '198.51.100.1', ...options.headers }
});
const usage = (scope, now = Date.now()) => env.DB.sqlite.prepare('SELECT * FROM daily_usage WHERE scope=? AND period=?').get(scope, utcDay(now));
function seedUser(uid) {
  env.DB.sqlite.prepare('INSERT OR IGNORE INTO users(uid,handle,display_name,color,created_at) VALUES(?,?,?,?,1)').run(uid, uid, uid, '#8b7dff');
}
async function indexEmail(uid, email) {
  seedUser(uid); await rememberRecoveryEmail(env, { sub: uid, email, email_verified: true });
}

test('recovery checks allowed Origin and backend configuration before requiring JWT or spending quota', async () => {
  const missingOrigin = await recover('password', 'alice@example.test', { headers: { Origin: '' } });
  assert.equal(missingOrigin.status, 403); assert.equal(missingOrigin.data.error.code, 'origin_not_allowed');
  const wrongOrigin = await recover('password', 'alice@example.test', { headers: { Origin: 'https://attacker.example' } });
  assert.equal(wrongOrigin.status, 403);
  env.FIREBASE_WEB_API_KEY = 'REPLACE_PUBLIC_KEY';
  const notConfigured = await recover('password', 'alice@example.test');
  assert.equal(notConfigured.status, 503); assert.equal(notConfigured.data.error.code, 'recovery_setup_required');
  assert.equal(provider.calls.length, 0); assert.equal(google.calls.length, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM daily_usage').get().n, 0);
  env.FIREBASE_PROJECT_ID = 'REPLACE_PROJECT';
  assert.equal((await recover('username', 'alice@example.test')).data.error.code, 'setup_required');
});

test('password recovery works without authentication and known/unknown provider results have one public response', async () => {
  const success = accepted(await recover('password', ' Alice@Example.Test '));
  provider.status = 400;
  const unknown = accepted(await recover('password', 'nobody@example.test', { ip: '198.51.100.2' }));
  assert.deepEqual(unknown, success);
  assert.equal(provider.calls.length, 2);
  assert.equal(provider.calls[0].payload.requestType, 'PASSWORD_RESET');
  assert.equal(provider.calls[0].payload.email, 'alice@example.test');
  assert.equal(provider.calls[0].method, 'POST');
  assert.equal(provider.calls[0].url.pathname, '/v1/accounts:sendOobCode');
  assert.equal(provider.calls[0].url.searchParams.get('key'), env.FIREBASE_WEB_API_KEY);
  assert.equal(google.calls.length, 0, 'Recovery should not request JWT keys or Firestore documents');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  const publicText = JSON.stringify(success);
  for (const privateValue of ['alice@example.test', 'nobody@example.test', 'DO_NOT_EXPOSE_PROVIDER_RESPONSE', 'EMAIL_NOT_FOUND', 'private-provider-diagnostic']) assert.equal(publicText.includes(privateValue), false);
  assert.equal(success.retryAfter, 60);
});

test('username recovery sends only to verified indexed active accounts and never returns their identity', async () => {
  const signedIn = ok(await call(worker, env, '/v1/bootstrap'));
  const known = accepted(await recover('username', 'alice@example.test'));
  const unknown = accepted(await recover('username', 'unknown@example.test', { ip: '198.51.100.2' }));
  assert.deepEqual(known, unknown); assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].payload.requestType, 'EMAIL_SIGNIN');
  assert.equal(provider.calls[0].payload.canHandleCodeInApp, true);
  assert.equal(provider.calls[0].payload.email, 'alice@example.test');
  const publicText = JSON.stringify(known);
  assert.equal(publicText.includes(signedIn.user.handle), false); assert.equal(publicText.includes('alice@example.test'), false);
  assert.equal('email_hash' in signedIn.user, false); assert.equal('email' in signedIn.user, false);
  assert.equal(usage('recovery-send-username').requests, 1);
  await indexEmail('disabled_user', 'disabled@example.test');
  env.DB.sqlite.prepare("UPDATE users SET disabled=1 WHERE uid='disabled_user'").run();
  assert.deepEqual(accepted(await recover('username', 'disabled@example.test', { ip: '198.51.100.3' })), known);
  assert.equal(provider.calls.length, 1);
});

test('unverified sign-ins cannot create recovery mappings and verified sign-ins use current claimed email', async () => {
  const unverified = await call(worker, env, '/v1/bootstrap', { uid: 'new_user', bearer: await token('new_user', { email_verified: false }) });
  assert.equal(unverified.status, 403);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM account_recovery').get().n, 0);
  ok(await call(worker, env, '/v1/bootstrap', { uid: 'new_user', bearer: await token('new_user', { email: 'current@example.test' }) }));
  const missing = accepted(await recover('username', 'new_user@example.test'));
  assert.equal(provider.calls.length, 0);
  const current = accepted(await recover('username', 'current@example.test', { ip: '198.51.100.2' }));
  assert.deepEqual(current, missing); assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].payload.email, 'current@example.test');
});

test('recovery redirects use the configured repository URL and ignore caller URLs, codes and email query parameters', async () => {
  await indexEmail('alice', 'alice@example.test');
  env.ALLOWED_ORIGINS += ',https://other-allowed.example';
  accepted(await recover('username', 'alice@example.test', { headers: { Origin: 'https://other-allowed.example' }, body: {
    continueUrl: 'https://attacker.example/steal', redirectUrl: 'javascript:alert(1)', url: 'https://attacker.example',
    username: 'forged_user', oobCode: 'forged_code', canHandleCodeInApp: false
  } }));
  const payload = provider.calls[0].payload;
  assert.equal(payload.continueUrl, origin + '/gambcord/?recover=username');
  assert.deepEqual([...new URL(payload.continueUrl).searchParams.keys()], ['recover']);
  assert.equal('username' in payload, false); assert.equal('oobCode' in payload, false);
  accepted(await recover('password', 'another@example.test', { ip: '198.51.100.2', body: { continueUrl: 'https://attacker.example' } }));
  assert.equal(provider.calls[1].payload.continueUrl, origin + '/gambcord/');
});

test('invalid public app URLs and invalid email lengths fail before any provider request', async () => {
  const badUrls = ['javascript:alert(1)', 'http://public.example/gambcord/', 'https://attacker.example/', origin + '/?email=leak@example.test', origin + '/#fragment', 'https://user:password@donutcord-test.github.io/'];
  for (const url of badUrls) {
    env.PUBLIC_APP_URL = url;
    const response = await recover('password', 'alice@example.test');
    assert.equal(response.status, 503, url); assert.equal(response.data.error.code, 'recovery_setup_required');
  }
  env.PUBLIC_APP_URL = origin + '/gambcord/';
  for (const email of ['', 'a@localhost', 'a@@example.test', 'a\n@example.test', 'a'.repeat(65) + '@example.test', 'a@' + 'b'.repeat(250) + '.test']) {
    const response = await recover('password', email);
    assert.equal(response.status, 400, JSON.stringify(email)); assert.equal(response.data.error.code, 'invalid_email');
  }
  assert.equal(normalizeRecoveryEmail('  Person+Tag@Example.Test  '), 'person+tag@example.test');
  assert.equal(provider.calls.length, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM daily_usage').get().n, 0);
});

test('password and username requests share the server-side email cooldown and Retry-After', async () => {
  await indexEmail('alice', 'alice@example.test');
  accepted(await recover('password', 'alice@example.test'));
  const next = await recover('username', 'ALICE@EXAMPLE.TEST', { ip: '198.51.100.2' });
  assert.equal(next.status, 429); assert.equal(next.data.error.code, 'recovery_rate_limited');
  assert.ok(Number(next.headers.get('retry-after')) >= 59); assert.ok(Number(next.headers.get('retry-after')) <= 60);
  assert.equal(provider.calls.length, 1);
  assert.equal(usage('recovery-attempts').requests, 2);
});

test('email cooldown is exactly sixty seconds and cannot be bypassed across UTC midnight', async () => {
  await limitRecovery(env, 'first@example.test', '198.51.100.1', NOW);
  await assert.rejects(limitRecovery(env, 'first@example.test', '198.51.100.2', NOW + 59999), error => error.status === 429 && error.retryAfter === 1);
  await limitRecovery(env, 'first@example.test', '198.51.100.3', NOW + 60000);
  const beforeMidnight = Date.parse('2026-11-30T23:59:50Z');
  await limitRecovery(env, 'midnight@example.test', '198.51.100.4', beforeMidnight);
  await assert.rejects(limitRecovery(env, 'midnight@example.test', '198.51.100.5', beforeMidnight + 20000), error => error.status === 429 && error.retryAfter === 40);
  await limitRecovery(env, 'midnight@example.test', '198.51.100.6', beforeMidnight + 60000);
});

test('per-IP recovery limits enforce five per hour and ten per day without resetting at the next hour', async () => {
  const ip = '198.51.100.20';
  for (let i = 0; i < 5; i++) await limitRecovery(env, `ip-hour-one-${i}@example.test`, ip, NOW + i);
  await assert.rejects(limitRecovery(env, 'hour-six@example.test', ip, NOW + 10), errorIs(429, 'recovery_rate_limited'));
  for (let i = 0; i < 5; i++) await limitRecovery(env, `ip-hour-two-${i}@example.test`, ip, NOW + HOUR + i);
  await assert.rejects(limitRecovery(env, 'day-eleven@example.test', ip, NOW + 2 * HOUR), error => error.status === 429 && error.retryAfter === 12 * 3600);
  const row = env.DB.sqlite.prepare("SELECT hour_count,day_count FROM recovery_limits WHERE key LIKE 'ip:%'").get();
  assert.equal(row.hour_count, 5); assert.equal(row.day_count, 10);
  await limitRecovery(env, 'new-day@example.test', ip, NOW + DAY);
  assert.equal(env.DB.sqlite.prepare("SELECT day_count FROM recovery_limits WHERE key LIKE 'ip:%'").get().day_count, 1);
});

test('per-email recovery limits enforce three per hour and five per day across different IPs', async () => {
  const email = 'email-limits@example.test';
  for (let i = 0; i < 3; i++) await limitRecovery(env, email, `198.51.100.${i + 1}`, NOW + i * 60000);
  await assert.rejects(limitRecovery(env, email, '198.51.100.4', NOW + 180000), errorIs(429, 'recovery_rate_limited'));
  await limitRecovery(env, email, '198.51.100.5', NOW + HOUR);
  await limitRecovery(env, email, '198.51.100.6', NOW + HOUR + 60000);
  await assert.rejects(limitRecovery(env, email, '198.51.100.7', NOW + 2 * HOUR), error => error.status === 429 && error.retryAfter === 12 * 3600);
  const row = env.DB.sqlite.prepare("SELECT hour_count,day_count FROM recovery_limits WHERE key LIKE 'email:%'").get();
  assert.equal(row.hour_count, 2); assert.equal(row.day_count, 5);
  await limitRecovery(env, email, '198.51.100.8', NOW + DAY);
  assert.equal(env.DB.sqlite.prepare("SELECT day_count FROM recovery_limits WHERE key LIKE 'email:%'").get().day_count, 1);
});

test('simultaneous requests cannot overspend the last per-IP or per-email recovery slot', async () => {
  for (let i = 0; i < 4; i++) await limitRecovery(env, `prime-${i}@example.test`, '198.51.100.20', NOW);
  const ipResults = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => limitRecovery(env, `ip-race-${i}@example.test`, '198.51.100.20', NOW + 1000)));
  assert.equal(ipResults.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(ipResults.filter(result => result.status === 'rejected' && result.reason.status === 429).length, 7);
  assert.equal(env.DB.sqlite.prepare("SELECT MAX(hour_count) AS n FROM recovery_limits WHERE key LIKE 'ip:%'").get().n, 5);
  await limitRecovery(env, 'email-race@example.test', '198.51.100.30', NOW);
  await limitRecovery(env, 'email-race@example.test', '198.51.100.31', NOW + 60000);
  const emailResults = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => limitRecovery(env, 'email-race@example.test', `198.51.100.${40 + i}`, NOW + 120000)));
  assert.equal(emailResults.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(emailResults.filter(result => result.status === 'rejected' && result.reason.status === 429).length, 7);
  assert.equal(env.DB.sqlite.prepare("SELECT MAX(hour_count) AS n FROM recovery_limits WHERE key LIKE 'email:%'").get().n, 3);
});

test('the shared recovery attempt budget stops exactly at two hundred under concurrent callers', async () => {
  const results = await Promise.allSettled(Array.from({ length: 210 }, (_, i) => limitRecovery(env, `global-${i}@example.test`, `198.51.100.${i + 1}`, NOW)));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 200);
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'recovery_daily_limit').length, 10);
  assert.equal(usage('recovery-attempts', NOW).requests, 200);
  assert.equal(usage('app', NOW).requests, 200);
  await limitRecovery(env, 'tomorrow@example.test', '203.0.113.1', NOW + DAY);
  assert.equal(usage('recovery-attempts', NOW + DAY).requests, 1);
  const stored = JSON.stringify(env.DB.sqlite.prepare('SELECT * FROM recovery_limits').all());
  assert.equal(stored.includes('@example.test'), false); assert.equal(stored.includes('198.51.100.'), false);
});

test('public recovery also respects the shared application budget and fails before calling the provider', async () => {
  env.MAX_API_REQUESTS_PER_DAY = '1';
  accepted(await recover('password', 'first@example.test'));
  const refused = await recover('password', 'second@example.test', { ip: '198.51.100.2' });
  assert.equal(refused.status, 503); assert.equal(refused.data.error.code, 'daily_safety_limit');
  assert.equal(provider.calls.length, 1); assert.equal(usage('app').requests, 1); assert.equal(usage('recovery-attempts').requests, 2);
});

test('password recovery retains provider headroom by sending at most seventy-five emails per UTC day', async () => {
  const responses = await Promise.all(Array.from({ length: 80 }, (_, i) => recover('password', `password-${i}@example.test`, { ip: `198.51.100.${i + 1}` })));
  const first = accepted(responses[0]);
  for (const response of responses) assert.deepEqual(accepted(response), first);
  assert.equal(provider.calls.length, 75); assert.equal(usage('recovery-send-password').requests, 75);
  assert.equal(usage('recovery-attempts').requests, 80); assert.equal(usage('app').requests, 80);
});

test('username recovery retains free email-link headroom and sends at most four links per UTC day', async () => {
  for (let i = 0; i < 6; i++) await indexEmail(`known_${i}`, `known-${i}@example.test`);
  const responses = await Promise.all(Array.from({ length: 6 }, (_, i) => recover('username', `known-${i}@example.test`, { ip: `198.51.100.${i + 1}` })));
  const first = accepted(responses[0]);
  for (const response of responses) assert.deepEqual(accepted(response), first);
  assert.equal(provider.calls.length, 4); assert.equal(usage('recovery-send-username').requests, 4);
  assert.equal(provider.calls.every(call => call.payload.requestType === 'EMAIL_SIGNIN'), true);
  assert.equal(usage('recovery-attempts').requests, 6);
});

test('provider errors and network failures remain generic and consume the email reservation', async () => {
  provider.status = 400;
  const rejected = accepted(await recover('password', 'missing@example.test'));
  provider.networkError = true;
  const unavailable = accepted(await recover('password', 'outage@example.test', { ip: '198.51.100.2' }));
  assert.deepEqual(unavailable, rejected);
  assert.equal(provider.calls.length, 2); assert.equal(usage('recovery-send-password').requests, 2);
  assert.equal(env.DB.sqlite.prepare("SELECT value FROM app_state WHERE key='recovery_provider_errors'").get().value, 2);
  assert.equal(JSON.stringify(rejected).includes('EMAIL_NOT_FOUND'), false);
  assert.equal(JSON.stringify(rejected).includes('missing@example.test'), false);
});

test('verified-email indexing is private, normalized, idempotent and updated when a verified address changes', async () => {
  seedUser('alice'); seedUser('bob');
  for (const claims of [{ sub: 'alice', email: 'alice@example.test', email_verified: false }, { sub: 'alice', email_verified: true }, { sub: 'alice', email: 'invalid', email_verified: true }]) await rememberRecoveryEmail(env, claims);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM account_recovery').get().n, 0);
  await rememberRecoveryEmail(env, { sub: 'alice', email: ' Alice@Example.Test ', email_verified: true });
  const first = env.DB.sqlite.prepare("SELECT * FROM account_recovery WHERE uid='alice'").get();
  assert.match(first.email_hash, /^[0-9a-f]{64}$/); assert.equal(JSON.stringify(first).includes('@'), false);
  env.DB.sqlite.prepare("UPDATE account_recovery SET updated_at=123 WHERE uid='alice'").run();
  await rememberRecoveryEmail(env, { sub: 'alice', email: 'alice@example.test', email_verified: true });
  assert.equal(env.DB.sqlite.prepare("SELECT updated_at FROM account_recovery WHERE uid='alice'").get().updated_at, 123);
  await rememberRecoveryEmail(env, { sub: 'alice', email: 'new-address@example.test', email_verified: true });
  const changed = env.DB.sqlite.prepare("SELECT * FROM account_recovery WHERE uid='alice'").get();
  assert.notEqual(changed.email_hash, first.email_hash);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM account_recovery').get().n, 1);
  await rememberRecoveryEmail(env, { sub: 'bob', email: 'new-address@example.test', email_verified: true });
  const rows = env.DB.sqlite.prepare('SELECT * FROM account_recovery').all();
  assert.equal(rows.length, 1); assert.equal(rows[0].uid, 'bob'); assert.equal(rows[0].email_hash, changed.email_hash);
});

test('expired recovery identities are cleaned in bounded batches while current counters remain intact', async () => {
  const insert = env.DB.sqlite.prepare('INSERT INTO recovery_limits(key,hour,hour_count,day,day_count,last_at) VALUES(?,0,1,0,1,?)');
  for (let i = 0; i < 25; i++) insert.run(`expired-${i}`, NOW - 8 * DAY - i);
  await limitRecovery(env, 'fresh@example.test', '198.51.100.1', NOW);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM recovery_limits WHERE key LIKE 'expired-%'").get().n, 15);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM recovery_limits WHERE key LIKE 'email:%' OR key LIKE 'ip:%'").get().n, 2);
});
