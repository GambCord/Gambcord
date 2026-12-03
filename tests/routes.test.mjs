import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/src/index.js';
import { resetAuthCaches } from '../backend/src/auth.js';
import { resetFirestoreCaches } from '../backend/src/firestore.js';
import { environment, mockGoogle, call, setupTwoMembers, origin } from './fixtures.mjs';

let env, google;
beforeEach(() => { resetAuthCaches(); resetFirestoreCaches(); env = environment(); google = mockGoogle(); });
afterEach(() => { google.restore(); env.DB.close(); });
const releaseCooldown = async (uid = 'alice') => env.DB.prepare('UPDATE user_limits SET last_send_at=0,send_count=0 WHERE uid=?').bind(uid).run();
const send = (channelId, body, uid = 'alice', id = crypto.randomUUID()) => call(worker, env, `/v1/channels/${channelId}/messages`, { uid, method: 'POST', body: { id, body } });

test('Health is public but chat and profiles require authentication and valid origin', async () => {
  assert.equal((await call(worker, env, '/health', { noAuth: true })).status, 200);
  assert.equal((await call(worker, env, '/v1/bootstrap', { noAuth: true })).status, 401);
  assert.equal((await call(worker, env, '/v1/bootstrap', { headers: { Origin: 'https://unexpected.example' } })).status, 403);
  const accepted = await call(worker, env, '/v1/bootstrap');
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('access-control-allow-origin'), origin);
  assert.equal(accepted.headers.get('cache-control'), 'no-store');
  assert.equal(accepted.data.user.id, 'alice');
});

test('A server, channel, invite and second membership work together', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  assert.equal(channel.name, 'general');
  const view = await call(worker, env, `/v1/servers/${server.id}`, { uid: 'bob' });
  assert.equal(view.status, 200);
  assert.equal(view.data.members.length, 2);
  const added = await call(worker, env, `/v1/servers/${server.id}/channels`, { method: 'POST', body: { name: 'minecraft', description: 'Talk blocks.' } });
  assert.equal(added.status, 200);
  assert.equal(added.data.channel.name, 'minecraft');
  const denied = await call(worker, env, `/v1/servers/${server.id}/channels`, { uid: 'bob', method: 'POST', body: { name: 'hijacked', description: '' } });
  assert.equal(denied.status, 403);
});

test('Non-members cannot read, send, invite themselves, or observe private messages through Firestore', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  await send(channel.id, 'Private community text');
  const before = google.firestoreCalls().length;
  for (const path of [`/v1/servers/${server.id}`, `/v1/channels/${channel.id}/messages`]) assert.equal((await call(worker, env, path, { uid: 'eve' })).status, 403);
  assert.equal((await send(channel.id, 'Intrusion', 'eve')).status, 403);
  assert.equal((await call(worker, env, `/v1/servers/${server.id}/invites`, { method: 'POST', uid: 'eve', body: {} })).status, 403);
  assert.equal(google.firestoreCalls().length, before);
  const outsider = await call(worker, env, '/v1/bootstrap', { uid: 'eve' });
  assert.deepEqual(outsider.data.servers, []);
  assert.deepEqual(outsider.data.channels, []);
});

test('Message retries reuse the accepted record without duplicates, revision bumps, or extra Firestore writes', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const id = crypto.randomUUID();
  const first = await send(channel.id, 'Hello 🍩', 'alice', id);
  assert.equal(first.status, 200);
  const writes = google.firestoreCalls().filter(call => call.method === 'PATCH').length;
  const retry = await send(channel.id, 'Hello 🍩', 'alice', id);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.message.id, first.data.message.id);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first()).n, 1);
  assert.equal((await env.DB.prepare('SELECT revision FROM channels WHERE id=?').bind(channel.id).first()).revision, 1);
  assert.equal((await env.DB.prepare("SELECT value FROM app_state WHERE key='messages'").first()).value, 1);
  assert.equal(google.firestoreCalls().filter(call => call.method === 'PATCH').length, writes);
});

test('A successful latest-page read uses one Firestore document, then unchanged polling uses none', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  await send(channel.id, 'Freshly baked');
  const count = google.firestoreCalls().length;
  const first = await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' });
  assert.equal(first.status, 200);
  assert.equal(first.data.messages[0].body, 'Freshly baked');
  assert.equal(first.data.status.mode, 'firestore');
  assert.equal(google.firestoreCalls().length, count + 1);
  const second = await call(worker, env, `/v1/channels/${channel.id}/messages?knownRevision=${first.data.revision}`, { uid: 'bob' });
  assert.equal(second.data.unchanged, true);
  assert.equal(google.firestoreCalls().length, count + 1);
});

test('Firestore quota exhaustion preserves accepted messages and supports ongoing D1 chat', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  google.firestoreStatus = 429;
  const first = await send(channel.id, 'Stored during a Firebase outage');
  assert.equal(first.status, 200);
  assert.equal(first.data.status.mode, 'backup');
  assert.equal((await env.DB.prepare('SELECT body FROM messages').first()).body, first.data.message.body);
  const second = await send(channel.id, 'The reply is also saved', 'bob');
  assert.equal(second.status, 200);
  assert.equal(second.data.status.mode, 'backup');
  const view = await call(worker, env, `/v1/channels/${channel.id}/messages`);
  assert.equal(view.status, 200);
  assert.equal(view.data.messages.length, 2);
  assert.equal(google.firestoreCalls().length, 1);
});

test('A stale snapshot never replaces newer canonical content and is repaired', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const sent = await send(channel.id, 'Original content');
  await env.DB.batch([
    env.DB.prepare('UPDATE messages SET body=?,edited_at=? WHERE id=?').bind('New canonical content', Date.now(), sent.data.message.id),
    env.DB.prepare('UPDATE channels SET revision=revision+1 WHERE id=?').bind(channel.id)
  ]);
  const first = await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' });
  assert.equal(first.data.messages[0].body, 'New canonical content');
  assert.equal(first.data.revision, 2);
  const repaired = await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' });
  assert.equal(repaired.data.messages[0].body, 'New canonical content');
  assert.equal(repaired.data.status.mode, 'firestore');
});

test('A message changed while Firestore is being read cannot slip through the revision check', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const sent = await send(channel.id, 'Before concurrent edit');
  google.onRead = async () => {
    google.onRead = null;
    await env.DB.batch([
      env.DB.prepare('UPDATE messages SET body=? WHERE id=?').bind('Concurrent edit', sent.data.message.id),
      env.DB.prepare('UPDATE channels SET revision=revision+1 WHERE id=?').bind(channel.id)
    ]);
  };
  const view = await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' });
  assert.equal(view.data.messages[0].body, 'Concurrent edit');
  assert.equal(view.data.revision, 2);
});

test('Authors can edit/delete their messages; other members cannot edit them; owners can moderate', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const sent = await send(channel.id, 'Original');
  const path = `/v1/channels/${channel.id}/messages/${sent.data.message.id}`;
  assert.equal((await call(worker, env, path, { method: 'PATCH', uid: 'bob', body: { body: 'Tampered' } })).status, 403);
  assert.equal((await call(worker, env, path, { method: 'DELETE', uid: 'bob' })).status, 403);
  await releaseCooldown();
  const edited = await call(worker, env, path, { method: 'PATCH', body: { body: 'Edited' } });
  assert.equal(edited.data.message.body, 'Edited');
  await releaseCooldown();
  assert.equal((await call(worker, env, path, { method: 'DELETE' })).status, 200);
  const removed = await call(worker, env, `/v1/channels/${channel.id}/messages`);
  assert.equal(removed.data.messages[0].deleted, true);
  assert.equal(removed.data.messages[0].body, '');
  const bobsMessage = await send(channel.id, 'Owner can remove this', 'bob');
  await releaseCooldown();
  assert.equal((await call(worker, env, `/v1/channels/${channel.id}/messages/${bobsMessage.data.message.id}`, { method: 'DELETE' })).status, 200);
});

test('Removing server membership takes effect on the next request without waiting for a token to expire', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  await send(channel.id, 'Private');
  await env.DB.prepare('DELETE FROM memberships WHERE server_id=? AND user_id=?').bind(server.id, 'bob').run();
  const calls = google.firestoreCalls().length;
  assert.equal((await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' })).status, 403);
  assert.equal(google.firestoreCalls().length, calls);
});

test('Direct conversations are shared only by the exact two participants, including against server owners', async () => {
  const { bob } = await setupTwoMembers(worker, env);
  const charlie = await call(worker, env, '/v1/bootstrap', { uid: 'charlie' });
  const first = await call(worker, env, '/v1/dms', { method: 'POST', uid: 'bob', body: { handle: charlie.data.user.handle } });
  assert.equal(first.status, 200);
  const again = await call(worker, env, '/v1/dms', { method: 'POST', uid: 'charlie', body: { handle: bob.handle } });
  assert.equal(again.data.channel.id, first.data.channel.id);
  await send(first.data.channel.id, 'A private DM', 'bob');
  assert.equal((await call(worker, env, `/v1/channels/${first.data.channel.id}/messages`, { uid: 'charlie' })).data.messages[0].body, 'A private DM');
  assert.equal((await call(worker, env, `/v1/channels/${first.data.channel.id}/messages`)).status, 403);
});

test('Cursor pagination returns every record once even when all timestamps match', async () => {
  const { channel, alice } = await setupTwoMembers(worker, env);
  const ids = Array.from({ length: 65 }, () => crypto.randomUUID());
  await env.DB.batch(ids.map((id, index) => env.DB.prepare('INSERT INTO messages(id,channel_id,author_id,author_handle,author_name,author_color,body,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(id, channel.id, alice.id, alice.handle, alice.displayName, alice.color, `Message ${index}`, 10000)));
  await env.DB.prepare('UPDATE channels SET revision=65 WHERE id=?').bind(channel.id).run();
  const seen = []; let cursor = null;
  for (let page = 0; page < 3; page++) {
    const result = await call(worker, env, `/v1/channels/${channel.id}/messages${cursor ? '?before=' + encodeURIComponent(cursor) : ''}`);
    assert.equal(result.status, 200);
    seen.push(...result.data.messages.map(message => message.id));
    cursor = result.data.nextCursor;
  }
  assert.equal(cursor, null);
  assert.equal(seen.length, 65);
  assert.equal(new Set(seen).size, 65);
  assert.deepEqual([...seen].sort(), [...ids].sort());
});

test('Handle uniqueness, cursor validation, and message size are checked on the server', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const profile = { handle: 'baker_alice', displayName: 'Alice', color: '#aabbcc' };
  assert.equal((await call(worker, env, '/v1/profile', { method: 'POST', body: profile })).status, 200);
  assert.equal((await call(worker, env, '/v1/profile', { method: 'POST', uid: 'bob', body: profile })).status, 409);
  assert.equal((await send(channel.id, 'a'.repeat(2001))).status, 400);
  assert.equal((await call(worker, env, `/v1/channels/${channel.id}/messages?before=broken`)).status, 400);
  assert.equal((await call(worker, env, `/v1/channels/${channel.id}/messages?knownRevision=NaN`)).status, 400);
});

test('Stored-message ceiling refuses a new message without acknowledging it or deleting existing history', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  env.MAX_MESSAGES = '1';
  assert.equal((await send(channel.id, 'Keep this')).status, 200);
  const rejected = await send(channel.id, 'Over capacity', 'bob');
  assert.equal(rejected.status, 507);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first()).n, 1);
  assert.equal((await env.DB.prepare('SELECT body FROM messages').first()).body, 'Keep this');
});

test('When D1 itself is unavailable the API fails closed and does not pretend a message was sent', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const realDB = env.DB;
  env.DB = { prepare() { throw new Error('D1 database unavailable'); } };
  const result = await send(channel.id, 'Must not be acknowledged');
  env.DB = realDB;
  assert.equal(result.status, 503);
  assert.equal(result.data.error.code, 'backup_unavailable');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first()).n, 0);
});
