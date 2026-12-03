import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/src/index.js';
import { inspectImage, UPLOAD_MAX_BYTES } from '../backend/src/uploads.js';
import { utcDay } from '../backend/src/quota.js';
import { environment, mockGoogle, setupTwoMembers, call, token, origin } from './fixtures.mjs';

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1WQAAAAASUVORK5CYII=', 'base64'));
const GIF = Uint8Array.from(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
let env, google, pair;
beforeEach(async () => { google = mockGoogle(); env = environment({ FIRESTORE_ENABLED: 'false' }); pair = await setupTwoMembers(worker, env); });
afterEach(() => { google.restore(); env.DB.close(); });
function cool(uid = 'alice') { env.DB.sqlite.prepare('UPDATE user_limits SET last_send_at=0,send_count=0 WHERE uid=?').run(uid); }
async function binary(path, { uid = 'alice', method = 'GET', bytes, mime = 'image/png', extra = {} } = {}) {
  const headers = { Origin: origin, Authorization: 'Bearer ' + await token(uid), ...extra };
  if (bytes !== undefined) { headers['Content-Type'] = mime; headers['X-File-Name'] = encodeURIComponent('my image.' + (mime === 'image/gif' ? 'gif' : 'png')); }
  const response = await worker.fetch(new Request('https://gambcord-api.test' + path, { method, headers, ...(bytes === undefined ? {} : { body: bytes, duplex: 'half' }) }), env);
  const image = response.headers.get('content-type')?.startsWith('image/');
  return { status: response.status, headers: response.headers, data: image ? new Uint8Array(await response.arrayBuffer()) : await response.json() };
}
async function upload(options = {}) { return binary(`/v1/channels/${options.channelId || pair.channel.id}/uploads`, { method: 'POST', bytes: PNG, ...options }); }
async function send(media, { uid = 'alice', channelId = pair.channel.id, id = crypto.randomUUID(), body = '' } = {}) {
  cool(uid); return call(worker, env, `/v1/channels/${channelId}/messages`, { uid, method: 'POST', body: { id, body, media } });
}
const count = () => Number(env.DB.sqlite.prepare("SELECT value FROM app_state WHERE key='upload_count'").get().value);
const size = () => Number(env.DB.sqlite.prepare("SELECT value FROM app_state WHERE key='upload_bytes'").get().value);

test('real binary routes preserve PNG/GIF bytes, private headers, CORS and canonical metadata', async () => {
  assert.equal((await call(worker,env,'/v1/register',{uid:'eve',method:'POST',body:{handle:'eve'}})).status,200);
  for (const [bytes, mime] of [[PNG, 'image/png'], [GIF, 'image/gif']]) {
    const created = await upload({ bytes, mime }); assert.equal(created.status, 200, JSON.stringify(created.data));
    assert.equal(created.data.media.mime, mime); assert.equal(created.data.media.size, bytes.length); assert.equal(created.data.media.width, 1);
    const id = created.data.media.attachmentId;
    assert.equal((await binary('/v1/uploads/' + id, { uid: 'bob' })).status, 404, 'pending bytes belong only to uploader');
    const sent = await send({ ...created.data.media, name: 'forged', width: 999 }); assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(sent.data.message.media.width, 1); assert.notEqual(sent.data.message.media.name, 'forged');
    const read = await binary('/v1/uploads/' + id, { uid: 'bob' }); assert.equal(read.status, 200); assert.deepEqual(read.data, bytes);
    assert.equal(read.headers.get('content-type'), mime); assert.equal(read.headers.get('cache-control'), 'private, no-store');
    assert.equal(read.headers.get('access-control-allow-origin'), origin); assert.equal(read.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await binary('/v1/uploads/' + id, { uid: 'eve' })).status, 403);
  }
  assert.equal(count(), 2); assert.equal(size(), PNG.length + GIF.length);
});

test('only raster images with matching MIME, bounded dimensions and bounded actual streams are accepted', async () => {
  for (const [bytes, mime] of [[new TextEncoder().encode('<svg onload="alert(1)"></svg>'), 'image/svg+xml'], [new Uint8Array(100), 'video/mp4'], [PNG, 'image/gif']]) {
    assert.equal((await upload({ bytes, mime })).status, 415);
  }
  const large = Uint8Array.from(PNG); large.set([0, 0, 64, 0], 16);
  assert.equal((await upload({ bytes: large })).status, 413);
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(UPLOAD_MAX_BYTES)); c.enqueue(PNG); c.close(); } });
  assert.equal((await upload({ bytes: stream })).status, 413, 'content-length is not required for the cap');
  assert.equal(count(), 0);
});

test('JPEG and WebP dimensions are parsed without accepting active document types', () => {
  const jpeg = Uint8Array.from([255,216,255,192,0,11,8,0,2,0,3,1,1,17,0,255,217]);
  assert.deepEqual(inspectImage(jpeg), { mime: 'image/jpeg', width: 3, height: 2 });
  const webp = new Uint8Array(30); webp.set(new TextEncoder().encode('RIFF')); webp[4]=22; webp.set(new TextEncoder().encode('WEBPVP8X'),8); webp[16]=10; webp[24]=2; webp[27]=1;
  assert.deepEqual(inspectImage(webp), { mime: 'image/webp', width: 3, height: 2 });
  assert.throws(() => inspectImage(new TextEncoder().encode('<html>hello</html>')), e => e.status === 415);
});

test('upload ownership and channel binding cannot be forged or cross-posted', async () => {
  const created = await upload(); const media = created.data.media;
  assert.equal((await send(media, { uid: 'bob' })).status, 409);
  const second = await call(worker, env, `/v1/servers/${pair.server.id}/channels`, { method: 'POST', body: { name: 'other', kind: 'text' } });
  assert.equal(second.status, 200); const cid = second.data.channel.id;
  assert.equal((await send(media, { channelId: cid })).status, 409);
  const id = crypto.randomUUID(); assert.equal((await send(media, { id })).status, 200);
  assert.equal((await send(media, { id })).status, 200, 'retry of same message is idempotent');
  assert.equal((await send(media)).status, 409, 'one attachment cannot be assigned to two messages');
  assert.equal(count(), 1);
});

test('voice channels and members without media permissions cannot upload', async () => {
  const voice = await call(worker, env, `/v1/servers/${pair.server.id}/channels`, { method: 'POST', body: { name: 'squad', kind: 'voice' } });
  assert.equal((await upload({ channelId: voice.data.channel.id })).status, 400);
  env.DB.sqlite.prepare('INSERT INTO server_timeouts(server_id,user_id,by_id,until_at,created_at) VALUES(?,?,?,?,?)').run(pair.server.id, 'bob', 'alice', Date.now() + 60000, Date.now());
  assert.equal((await upload({ uid: 'bob' })).status, 403);
  assert.equal(count(), 0);
});

test('blocking the author revokes download access, including a block during the binary read', async () => {
  const media = (await upload()).data.media; await send(media);
  const original = env.DB.prepare.bind(env.DB); let inject = true;
  env.DB.prepare = sql => {
    if (inject && sql === 'SELECT data FROM uploads WHERE id=?') return { bind(...args) { const stmt = original(sql).bind(...args); return { async first(column) { const value = await stmt.first(column); inject = false; env.DB.sqlite.prepare('INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)').run('bob','alice',Date.now()); return value; } }; } };
    return original(sql);
  };
  assert.equal((await binary('/v1/uploads/' + media.attachmentId, { uid: 'bob' })).status, 404);
  assert.equal((await binary('/v1/uploads/' + media.attachmentId, { uid: 'bob' })).status, 404);
});

test('deleting a sent image reclaims bytes; another user cannot delete a pending file', async () => {
  const media = (await upload()).data.media;
  assert.equal((await binary('/v1/uploads/' + media.attachmentId, { method: 'DELETE', uid: 'bob' })).status, 403);
  const sent = await send(media); const mid = sent.data.message.id;
  assert.equal((await binary('/v1/uploads/' + media.attachmentId, { method: 'DELETE' })).status, 409);
  cool(); const deleted = await call(worker, env, `/v1/channels/${pair.channel.id}/messages/${mid}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200); assert.equal(size(), 0); assert.equal(count(), 0);
  assert.equal((await binary('/v1/uploads/' + media.attachmentId)).status, 404);
});

test('replacing an image removes only the old file and attaches the new one', async () => {
  const first = (await upload()).data.media; const mid = (await send(first)).data.message.id;
  const second = (await upload({ bytes: GIF, mime: 'image/gif' })).data.media;
  cool(); const edited = await call(worker, env, `/v1/channels/${pair.channel.id}/messages/${mid}`, { method: 'PATCH', body: { body: 'new', media: second } });
  assert.equal(edited.status, 200, JSON.stringify(edited.data)); assert.equal(count(), 1); assert.equal(size(), GIF.length);
  assert.equal((await binary('/v1/uploads/' + first.attachmentId)).status, 404);
  assert.equal(env.DB.sqlite.prepare('SELECT message_id FROM uploads WHERE id=?').get(second.attachmentId).message_id, mid);
});

test('deleting a pending file during message insertion rejects the entire message', async () => {
  const media = (await upload()).data.media; const original = env.DB.batch.bind(env.DB); let inject = true;
  env.DB.batch = async statements => { if (inject && statements.some(s => /INSERT OR IGNORE INTO messages/.test(s.sql))) { inject = false; env.DB.sqlite.prepare('DELETE FROM uploads WHERE id=?').run(media.attachmentId); } return original(statements); };
  const result = await send(media); assert.equal(result.status, 409); assert.equal(result.data.error.code, 'upload_unavailable');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
});

test('a raced attachment replacement leaves the previous message and image untouched', async () => {
  const first = (await upload()).data.media; const mid = (await send(first, { body: 'original' })).data.message.id;
  const second = (await upload()).data.media; const original = env.DB.batch.bind(env.DB); let inject = true;
  env.DB.batch = async statements => { if (inject && statements.some(s => /UPDATE messages SET body=/.test(s.sql))) { inject = false; env.DB.sqlite.prepare('DELETE FROM uploads WHERE id=?').run(second.attachmentId); } return original(statements); };
  cool(); const result = await call(worker, env, `/v1/channels/${pair.channel.id}/messages/${mid}`, { method: 'PATCH', body: { body: 'should not save', media: second } });
  assert.equal(result.status, 409); assert.equal(count(), 1);
  assert.equal(env.DB.sqlite.prepare('SELECT body FROM messages WHERE id=?').get(mid).body, 'original');
  assert.equal(JSON.parse(env.DB.sqlite.prepare('SELECT media_json FROM message_media WHERE message_id=?').get(mid).media_json).attachmentId, first.attachmentId);
  assert.equal((await binary('/v1/uploads/' + first.attachmentId)).status, 200);
});

test('expired pending images are unreadable and bounded cleanup reclaims their storage', async () => {
  const media = (await upload()).data.media;
  env.DB.sqlite.prepare('UPDATE uploads SET created_at=? WHERE id=?').run(Date.now() - 3600001, media.attachmentId);
  assert.equal((await binary('/v1/uploads/' + media.attachmentId)).status, 404);
  assert.equal((await send(media)).status, 409);
  assert.equal((await upload()).status, 200); assert.equal(count(), 1);
});

test('storage cap refuses another image without corruption and deleting pending bytes frees space', async () => {
  env.UPLOAD_TOTAL_BYTES = String(UPLOAD_MAX_BYTES);
  const full = new Uint8Array(UPLOAD_MAX_BYTES); full.set(PNG);
  const media = (await upload({ bytes: full })).data.media; assert.equal(size(), UPLOAD_MAX_BYTES);
  const result = await upload(); assert.equal(result.status, 507); assert.equal(result.data.error.code, 'upload_storage_limit');
  assert.equal(count(), 1); assert.equal((await binary('/v1/uploads/' + media.attachmentId, { method: 'DELETE' })).status, 200);
  assert.equal((await upload()).status, 200); assert.equal(size(), PNG.length);
});

test('concurrent uploads share the per-user final allowance and the app daily cap', async () => {
  env.DB.sqlite.prepare('INSERT INTO daily_usage(scope,period,requests) VALUES(?,?,19)').run('upload-user-alice', utcDay());
  const results = await Promise.all([upload(), upload()]); assert.deepEqual(results.map(r => r.status).sort(), [200,429]); assert.equal(count(), 1);
  env.DB.sqlite.prepare("UPDATE daily_usage SET requests=100 WHERE scope='uploads'").run();
  const result = await upload({ uid: 'bob' }); assert.equal(result.status, 429); assert.equal(result.data.error.code, 'upload_app_limit');
});

test('binary image requests require verified Firebase authentication and approved origin', async () => {
  const media = (await upload()).data.media;
  const missing = await worker.fetch(new Request('https://gambcord-api.test/v1/uploads/' + media.attachmentId, { headers: { Origin: origin } }), env);
  assert.equal(missing.status, 401);
  const badOrigin = await binary('/v1/uploads/' + media.attachmentId, { extra: { Origin: 'https://evil.invalid' } }); assert.equal(badOrigin.status, 403);
  const unverified = await worker.fetch(new Request('https://gambcord-api.test/v1/uploads/' + media.attachmentId, { headers: { Origin: origin, Authorization: 'Bearer ' + await token('alice', { email_verified: false }) } }), env);
  assert.equal(unverified.status, 403);
});
