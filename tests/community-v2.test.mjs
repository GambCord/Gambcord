import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../backend/src/index.js';
import { resetAuthCaches } from '../backend/src/auth.js';
import { resetFirestoreCaches } from '../backend/src/firestore.js';
import { environment, mockGoogle, call, setupTwoMembers } from './fixtures.mjs';
import { TestD1 } from './d1-adapter.mjs';

let env, google;
beforeEach(() => { resetAuthCaches(); resetFirestoreCaches(); env = environment(); google = mockGoogle(); });
afterEach(() => { google.restore(); env.DB.close(); });

function ok(response, expected = 200) {
  assert.equal(response.status, expected, JSON.stringify(response.data));
  return response.data;
}
const cooldown = async (uid = 'alice') => env.DB.prepare('UPDATE user_limits SET last_send_at=0,send_count=0 WHERE uid=?').bind(uid).run();
const post = (path, body, uid = 'alice', method = 'POST') => call(worker, env, path, { method, body, uid });
const send = (channel, body = 'A shared message', uid = 'alice', media) => post(`/v1/channels/${channel}/messages`, { id: crypto.randomUUID(), body, ...(media ? { media } : {}) }, uid);
const role = async (server, name, position, permissions, uid = 'alice') => ok(await post(`/v1/servers/${server}/roles`, { name, color: '#8b7dff', position, permissions }, uid)).role;
const assign = (server, uid, roleIds, by = 'alice') => post(`/v1/servers/${server}/members/${uid}/roles`, { roleIds }, by, 'PUT');
const overrides = (channel, entries) => post(`/v1/channels/${channel}/permissions`, { overrides: entries }, 'alice', 'PUT');
const moderate = (server, uid, action, by = 'alice', extra = {}) => post(`/v1/servers/${server}/members/${uid}/moderate`, { action, ...extra }, by);

test('v2 adds roles and customization without losing v1 accounts, messages, or member access', async () => {
  env.DB.close();
  env.DB = new TestD1(new URL('./fixtures/v1-schema.sql', import.meta.url));
  const db = env.DB.sqlite;
  db.exec(`INSERT INTO users(uid,handle,display_name,color,created_at) VALUES('alice','alice_legacy','Alice Legacy','#8b7dff',1);
    INSERT INTO servers(id,name,icon,color,owner_id,created_at) VALUES('legacy_server','Legacy server','G','#8b7dff','alice',2);
    INSERT INTO memberships(server_id,user_id,joined_at) VALUES('legacy_server','alice',3);
    INSERT INTO channels(id,server_id,kind,name,description,created_at) VALUES('legacy_channel','legacy_server','text','general','Existing history',4);
    INSERT INTO messages(id,channel_id,author_id,author_handle,author_name,author_color,body,created_at) VALUES('legacy_message','legacy_channel','alice','alice_legacy','Alice Legacy','#8b7dff','Preserved history',5);
    UPDATE app_state SET value=1 WHERE key='messages';`);
  const schema = readFileSync(new URL('../backend/schema.sql', import.meta.url), 'utf8');
  db.exec(schema); db.exec(schema);
  const boot = ok(await call(worker, env, '/v1/bootstrap'));
  assert.equal(boot.user.handle, 'alice_legacy');
  assert.equal(boot.servers.length, 1);
  const server = ok(await call(worker, env, '/v1/servers/legacy_server'));
  assert.equal(server.roles.filter(item => item.isEveryone).length, 1);
  assert.equal(server.server.memberCount, 1);
  assert.equal(server.myPermissions.manageRoles, true);
  const history = ok(await call(worker, env, '/v1/channels/legacy_channel/messages'));
  assert.equal(history.messages[0].body, 'Preserved history');
  assert.equal(db.prepare("SELECT value FROM app_state WHERE key='messages'").get().value, 1);
});

test('channel view overrides filter bootstrap and reject reads/actions while owners retain access', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  const state = ok(await call(worker, env, `/v1/servers/${server.id}`));
  const everyone = state.roles.find(item => item.isEveryone);
  ok(await overrides(channel.id, [{ roleId: everyone.id, allow: [], deny: ['viewChannel'] }]));
  const bob = ok(await call(worker, env, '/v1/bootstrap', { uid: 'bob' }));
  assert.equal(bob.channels.some(item => item.id === channel.id), false);
  assert.equal((await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' })).status, 403);
  assert.equal((await send(channel.id, 'Should be blocked', 'bob')).status, 403);
  assert.equal((await call(worker, env, `/v1/channels/${channel.id}/permissions`, { uid: 'bob' })).status, 403);
  assert.equal((await call(worker, env, `/v1/channels/${channel.id}/messages`)).status, 200);
  const readers = await role(server.id, 'Readers', 10, {});
  ok(await assign(server.id, 'bob', [readers.id]));
  ok(await overrides(channel.id, [
    { roleId: everyone.id, allow: [], deny: ['viewChannel'] },
    { roleId: readers.id, allow: ['viewChannel'], deny: ['sendMessages'] }
  ]));
  const view = ok(await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' }));
  assert.equal(view.permissions.viewChannel, true);
  assert.equal(view.permissions.sendMessages, false);
  assert.equal((await send(channel.id, 'Read only means read only', 'bob')).status, 403);
});

test('role managers cannot grant unowned permissions, outrank themselves, or change protected members', async () => {
  const { server } = await setupTwoMembers(worker, env);
  await call(worker, env, '/v1/bootstrap', { uid: 'charlie' });
  const invite = ok(await post(`/v1/servers/${server.id}/invites`, {}));
  ok(await post('/v1/invites/join', { code: invite.code }, 'charlie'));
  const helper = await role(server.id, 'Role helper', 50, { manageRoles: true, kickMembers: true });
  const elevated = await role(server.id, 'Senior moderator', 75, { banMembers: true });
  ok(await assign(server.id, 'bob', [helper.id]));
  assert.equal((await post(`/v1/servers/${server.id}/roles`, { name: 'Escalation', color: '#ffffff', position: 25, permissions: { banMembers: true } }, 'bob')).status, 403);
  assert.equal((await post(`/v1/servers/${server.id}/roles`, { name: 'Equal rank', color: '#ffffff', position: 50, permissions: {} }, 'bob')).status, 403);
  assert.equal((await assign(server.id, 'charlie', [elevated.id], 'bob')).status, 403);
  assert.equal((await assign(server.id, 'bob', [], 'bob')).status, 403);
  assert.equal((await assign(server.id, 'alice', [], 'bob')).status, 403);
  const junior = await role(server.id, 'Junior helper', 10, { kickMembers: true }, 'bob');
  ok(await assign(server.id, 'charlie', [junior.id], 'bob'));
  assert.equal((await moderate(server.id, 'bob', 'kick', 'charlie')).status, 403);
  assert.equal((await moderate(server.id, 'alice', 'kick', 'bob')).status, 403);
  assert.equal((await moderate(server.id, 'bob', 'kick', 'bob')).status, 403);
  ok(await moderate(server.id, 'charlie', 'kick', 'bob'));
  assert.equal((await call(worker, env, `/v1/servers/${server.id}`, { uid: 'charlie' })).status, 403);
});

test('timeouts block server content and moderation, allow reading and DMs, and expire automatically', async () => {
  const { server, channel, alice } = await setupTwoMembers(worker, env);
  const bobMessage = ok(await send(channel.id, 'Before timeout', 'bob')).message;
  const mod = await role(server.id, 'Moderator', 40, { manageChannels: true, createInvites: true, timeoutMembers: true });
  ok(await assign(server.id, 'bob', [mod.id]));
  ok(await moderate(server.id, 'bob', 'timeout', 'alice', { durationMinutes: 10, reason: 'Take a break' }));
  const read = ok(await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' }));
  assert.equal(read.permissions.sendMessages, false);
  assert.equal((await send(channel.id, 'During timeout', 'bob')).status, 403);
  assert.equal((await post(`/v1/channels/${channel.id}/messages/${bobMessage.id}`, { body: 'Edited during timeout' }, 'bob', 'PATCH')).status, 403);
  assert.equal((await post(`/v1/channels/${channel.id}/messages/${bobMessage.id}/reactions`, { emoji: '👍', active: true }, 'bob')).status, 403);
  assert.equal((await post(`/v1/servers/${server.id}/channels`, { name: 'bypass' }, 'bob')).status, 403);
  assert.equal((await post(`/v1/servers/${server.id}/invites`, {}, 'bob')).status, 403);
  const dm = ok(await post('/v1/dms', { handle: alice.handle }, 'bob')).channel;
  await cooldown('bob');
  ok(await send(dm.id, 'DM still works', 'bob'));
  env.DB.sqlite.prepare('UPDATE server_timeouts SET until_at=? WHERE server_id=? AND user_id=?').run(Date.now() - 1, server.id, 'bob');
  await cooldown('bob');
  ok(await send(channel.id, 'After expiry', 'bob'));
  assert.equal((await moderate(server.id, 'bob', 'timeout', 'alice', { durationMinutes: 40321 })).status, 400);
});

test('kicks permit a later invitation while bans block it until an authorized unban', async () => {
  const { server, invite } = await setupTwoMembers(worker, env);
  ok(await moderate(server.id, 'bob', 'kick'));
  assert.equal(ok(await call(worker, env, `/v1/servers/${server.id}`)).server.memberCount, 1);
  ok(await post('/v1/invites/join', { code: invite }, 'bob'));
  ok(await moderate(server.id, 'bob', 'ban', 'alice', { reason: 'Repeated spam' }));
  assert.equal((await post('/v1/invites/join', { code: invite }, 'bob')).status, 403);
  assert.equal(ok(await call(worker, env, '/v1/bootstrap', { uid: 'bob' })).servers.length, 0);
  const banned = ok(await call(worker, env, `/v1/servers/${server.id}/bans`));
  assert.equal(banned.bans[0].user.id, 'bob');
  assert.equal(banned.bans[0].reason, 'Repeated spam');
  assert.equal((await call(worker, env, `/v1/servers/${server.id}/bans`, { uid: 'bob' })).status, 403);
  ok(await call(worker, env, `/v1/servers/${server.id}/bans/bob`, { method: 'DELETE' }));
  ok(await post('/v1/invites/join', { code: invite }, 'bob'));
  assert.equal(ok(await call(worker, env, `/v1/servers/${server.id}`)).server.memberCount, 2);
});

test('reactions are idempotent, viewer-specific, and never stored as personalized Firestore snapshots', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const message = ok(await send(channel.id)).message;
  const path = `/v1/channels/${channel.id}/messages/${message.id}/reactions`;
  const reacted = ok(await post(path, { emoji: '👍', active: true }, 'bob'));
  assert.deepEqual(reacted.reactions.find(item => item.emoji === '👍'), { emoji: '👍', count: 1, me: true });
  ok(await post(path, { emoji: '👍', active: true }, 'bob'));
  const alice = ok(await call(worker, env, `/v1/channels/${channel.id}/messages`)).messages[0];
  const bob = ok(await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' })).messages[0];
  assert.deepEqual(alice.reactions.find(item => item.emoji === '👍'), { emoji: '👍', count: 1, me: false });
  assert.equal(bob.reactions[0].me, true);
  assert.equal(env.DB.sqlite.prepare('SELECT count FROM message_reaction_counts WHERE message_id=?').get(message.id).count, 1);
  const snapshots = JSON.stringify([...google.documents.values()]);
  assert.equal(snapshots.includes('\\"me\\"'), false);
  await cooldown('bob');
  ok(await post(path, { emoji: '👍', active: false }, 'bob'));
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM message_reactions').get().n, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM message_reaction_counts').get().n, 0);
  assert.equal(env.DB.sqlite.prepare("SELECT value FROM app_state WHERE key='reactions'").get().value, 0);
  assert.equal((await post(path, { emoji: '<img src=x onerror=alert(1)>', active: true }, 'bob')).status, 400);
});

test('expanded picker reactions are accepted while the eight-type limit and validation remain enforced', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const message = ok(await send(channel.id)).message;
  const path = `/v1/channels/${channel.id}/messages/${message.id}/reactions`;
  const emojis = ['😀','😎','🥳','🐱','🍕','🚀','🎮','🏆'];
  for (const emoji of emojis) {
    await cooldown('bob');
    const result = ok(await post(path, { emoji, active: true }, 'bob'));
    assert.deepEqual(result.reactions.find(item => item.emoji === emoji), { emoji, count: 1, me: true });
  }
  await cooldown('bob');
  const ninth = await post(path, { emoji: '❤️', active: true }, 'bob');
  assert.equal(ninth.status, 409); assert.equal(ninth.data.error.code, 'reaction_limit');
  const invalid = await post(path, { emoji: '😀😎', active: true }, 'bob');
  assert.equal(invalid.status, 400); assert.equal(invalid.data.error.code, 'invalid_reaction');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM message_reaction_counts WHERE message_id=?').get(message.id).n, 8);
  await cooldown('bob');
  ok(await post(path, { emoji: '😀', active: false }, 'bob'));
  await cooldown('bob');
  const heart = ok(await post(path, { emoji: '❤', active: true }, 'bob'));
  assert.deepEqual(heart.reactions.find(item => item.emoji === '❤️'), { emoji: '❤️', count: 1, me: true });
});

test('media-only sends validate URLs and respect embed permissions on the backend', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  const media = { kind: 'video', url: 'https://youtu.be/dQw4w9WgXcQ' };
  const video = ok(await send(channel.id, '', 'bob', media)).message;
  assert.equal(video.media.kind, 'youtube');
  assert.match(video.media.embedUrl, /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
  const loaded = ok(await call(worker, env, `/v1/channels/${channel.id}/messages`)).messages[0];
  assert.equal(loaded.media.kind, 'youtube');
  await cooldown('bob');
  assert.equal((await send(channel.id, '', 'bob', { kind: 'image', url: 'javascript:alert(1)' })).status, 400);
  const everyone = ok(await call(worker, env, `/v1/servers/${server.id}`)).roles.find(item => item.isEveryone);
  ok(await overrides(channel.id, [{ roleId: everyone.id, allow: [], deny: ['embedLinks'] }]));
  assert.equal((await send(channel.id, '', 'bob', { kind: 'gif', url: 'https://media.example.com/wave.gif' })).status, 403);
  await cooldown('bob');
  const plain = ok(await send(channel.id, 'https://youtu.be/dQw4w9WgXcQ', 'bob')).message;
  assert.equal(plain.media, null);
});

test('friend requests require recipient acceptance and expose only public profile fields', async () => {
  const { alice, bob } = await setupTwoMembers(worker, env);
  const requested = ok(await post('/v1/friends', { handle: bob.handle }));
  assert.equal(requested.relationship, 'outgoing');
  const incoming = ok(await call(worker, env, '/v1/friends', { uid: 'bob' }));
  assert.equal(incoming.incoming[0].id, alice.id);
  assert.equal((await post(`/v1/friends/${bob.id}`, { action: 'accept' })).status, 403);
  ok(await post(`/v1/friends/${alice.id}`, { action: 'accept' }, 'bob'));
  const card = ok(await call(worker, env, `/v1/profiles/${bob.id}`));
  assert.equal(card.relationship, 'friends');
  assert.equal('email' in card.profile, false);
  assert.equal('email_verified' in card.profile, false);
  assert.equal(ok(await call(worker, env, '/v1/friends')).friends[0].id, bob.id);
  ok(await post(`/v1/friends/${bob.id}`, { action: 'remove' }));
  assert.equal(ok(await call(worker, env, `/v1/profiles/${bob.id}`)).relationship, 'none');
});

test('profile updates preserve omitted customization and messages show current profiles', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  ok(await send(channel.id));
  const saved = ok(await post('/v1/profile', { displayName: 'Alice Updated', bio: 'Hello from GambCord', avatarUrl: 'https://images.example.com/avatar.png', bannerUrl: 'https://images.example.com/banner.jpg', effect: 'orbit' })).user;
  assert.equal(saved.effect, 'orbit');
  ok(await post('/v1/profile', { displayName: 'Alice Again' }));
  const profile = ok(await call(worker, env, '/v1/profiles/alice', { uid: 'bob' })).profile;
  assert.equal(profile.effect, 'orbit');
  assert.equal(profile.bio, 'Hello from GambCord');
  const message = ok(await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' })).messages[0];
  assert.equal(message.author.displayName, 'Alice Again');
  assert.equal(message.author.bannerUrl, profile.bannerUrl);
  assert.equal((await post('/v1/profile', { effect: 'url(javascript:alert(1))' })).status, 400);
  ok(await post(`/v1/servers/${server.id}`, { bannerUrl: 'https://images.example.com/server.webp' }, 'alice', 'PATCH'));
  assert.equal(ok(await call(worker, env, `/v1/servers/${server.id}`, { uid: 'bob' })).server.bannerUrl, 'https://images.example.com/server.webp');
  assert.equal((await post(`/v1/servers/${server.id}`, { bannerUrl: 'https://images.example.com/hijack.webp' }, 'bob', 'PATCH')).status, 403);
});

test('access revoked while a Firestore read is in flight cannot leak a private channel', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  ok(await send(channel.id, 'Secret before the ban'));
  google.onRead = async () => {
    google.onRead = null;
    env.DB.sqlite.prepare('DELETE FROM memberships WHERE server_id=? AND user_id=?').run(server.id, 'bob');
  };
  const result = await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' });
  assert.equal(result.status, 403);
  assert.equal(JSON.stringify(result.data).includes('Secret before the ban'), false);
});

test('permission changes during a Firestore read are rechecked before returning content', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  ok(await send(channel.id, 'Secret before channel lock'));
  const everyone = ok(await call(worker, env, `/v1/servers/${server.id}`)).roles.find(item => item.isEveryone);
  google.onRead = async () => {
    google.onRead = null;
    ok(await overrides(channel.id, [{ roleId: everyone.id, allow: [], deny: ['viewChannel'] }]));
  };
  const result = await call(worker, env, `/v1/channels/${channel.id}/messages`, { uid: 'bob' });
  assert.equal(result.status, 403);
  assert.equal(JSON.stringify(result.data).includes('Secret before channel lock'), false);
});

test('content action limits include reactions and CORS supports permission editing PUT requests', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const message = ok(await send(channel.id)).message;
  const blocked = await post(`/v1/channels/${channel.id}/messages/${message.id}/reactions`, { emoji: '👍', active: true });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  const preflight = await call(worker, env, '/v1/channels/example/permissions', { noAuth: true, method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /PUT/);
});

test('channel managers cannot use overrides to grant missing permissions or change higher roles', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  const everyone = ok(await call(worker, env, `/v1/servers/${server.id}`)).roles.find(item => item.isEveryone);
  const helper = await role(server.id, 'Channel helper', 10, { manageChannels: true });
  const senior = await role(server.id, 'Senior staff', 80, { sendMessages: true });
  ok(await assign(server.id, 'bob', [helper.id]));
  ok(await post(`/v1/servers/${server.id}/roles/${everyone.id}`, { permissions: { viewChannel: true } }, 'alice', 'PATCH'));
  const path = `/v1/channels/${channel.id}/permissions`;
  assert.equal((await post(path, { overrides: [{ roleId: everyone.id, allow: ['embedLinks'], deny: [] }] }, 'bob', 'PUT')).status, 403);
  assert.equal((await post(path, { overrides: [{ roleId: senior.id, allow: ['viewChannel'], deny: [] }] }, 'bob', 'PUT')).status, 403);
  ok(await overrides(channel.id, [{ roleId: senior.id, allow: ['viewChannel'], deny: [] }]));
  // An unchanged protected entry may remain in the full replacement payload.
  ok(await post(path, { overrides: [
    { roleId: senior.id, allow: ['viewChannel'], deny: [] },
    { roleId: everyone.id, allow: ['viewChannel'], deny: [] }
  ] }, 'bob', 'PUT'));
});

test('a full ban list refuses the new ban atomically without silently kicking its target', async () => {
  const { server } = await setupTwoMembers(worker, env);
  const db = env.DB.sqlite;
  const user = db.prepare('INSERT INTO users(uid,handle,display_name,color,created_at) VALUES(?,?,?,?,?)');
  const ban = db.prepare('INSERT INTO server_bans(server_id,user_id,by_id,reason,created_at) VALUES(?,?,?,?,?)');
  for (let i = 0; i < 100; i++) {
    const id = 'banned_' + String(i).padStart(3, '0');
    user.run(id, id, id, '#8b7dff', i + 1); ban.run(server.id, id, 'alice', 'Old ban', i + 1);
  }
  const refused = await moderate(server.id, 'bob', 'ban');
  assert.equal(refused.status, 409);
  assert.equal(refused.data.error.code, 'ban_limit');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memberships WHERE server_id=? AND user_id=?').get(server.id, 'bob').n, 1);
  ok(await call(worker, env, `/v1/servers/${server.id}/bans/banned_000`, { method: 'DELETE' }));
  ok(await moderate(server.id, 'bob', 'ban'));
  assert.equal(ok(await call(worker, env, `/v1/servers/${server.id}/bans`)).bans.length, 100);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memberships WHERE server_id=? AND user_id=?').get(server.id, 'bob').n, 0);
});

test('a write authorized before a concurrent kick cannot commit after the membership is removed', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  const originalBatch = env.DB.batch.bind(env.DB);
  let interrupted = false;
  env.DB.batch = async statements => {
    if (!interrupted && statements[0]?.sql.includes('INSERT INTO mutation_guards')) {
      interrupted = true;
      env.DB.sqlite.prepare('DELETE FROM memberships WHERE server_id=? AND user_id=?').run(server.id, 'bob');
    }
    return originalBatch(statements);
  };
  const rejected = await send(channel.id, 'Must never commit', 'bob');
  assert.equal(rejected.status, 409);
  assert.equal(rejected.data.error.code, 'permissions_changed');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM mutation_guards').get().n, 0);
});

test('maximum-size bootstrap stays under free D1 invocation and binding limits', async () => {
  ok(await call(worker, env, '/v1/bootstrap'));
  const db = env.DB.sqlite;
  const addUser = db.prepare('INSERT INTO users(uid,handle,display_name,color,created_at) VALUES(?,?,?,?,1)');
  for (let i = 1; i < 100; i++) addUser.run('member_' + i, 'member_' + i, 'Member ' + i, '#8b7dff');
  const addServer = db.prepare('INSERT INTO servers(id,name,icon,color,owner_id,created_at) VALUES(?,?,?,?,?,1)');
  const addMember = db.prepare('INSERT INTO memberships(server_id,user_id,joined_at) VALUES(?,?,1)');
  const addRole = db.prepare('INSERT INTO server_roles(id,server_id,name,color,position,permissions) VALUES(?,?,?,?,?,15)');
  const addMemberRole = db.prepare('INSERT INTO member_roles(server_id,user_id,role_id) VALUES(?,?,?)');
  const addChannel = db.prepare("INSERT INTO channels(id,server_id,kind,name,description,created_at) VALUES(?,?,'text',?,'',1)");
  const addOverride = db.prepare('INSERT INTO channel_overrides(channel_id,role_id,allow_bits,deny_bits) VALUES(?,?,1,0)');
  for (let s = 0; s < 20; s++) {
    const sid = 'capacity_server_' + s;
    addServer.run(sid, 'Server ' + s, 'G', '#8b7dff', 'member_1');
    addMember.run(sid, 'alice');
    for (let m = 1; m < 100; m++) addMember.run(sid, 'member_' + m);
    for (let r = 1; r < 20; r++) {
      const rid = sid + '_role_' + r;
      addRole.run(rid, sid, 'Role ' + r, '#8b7dff', r);
      if (r <= 10) addMemberRole.run(sid, 'alice', rid);
    }
    for (let c = 0; c < 20; c++) {
      const cid = sid + '_channel_' + c;
      addChannel.run(cid, sid, 'channel-' + c);
      addOverride.run(cid, 'everyone_' + sid);
      for (let r = 1; r < 20; r++) addOverride.run(cid, sid + '_role_' + r);
    }
  }
  let calls = 0, statements = 0, maxBindings = 0;
  const originalPrepare = env.DB.prepare.bind(env.DB), originalBatch = env.DB.batch.bind(env.DB);
  const instrument = statement => new Proxy(statement, { get(target, property) {
    if (property === 'bind') return (...params) => { maxBindings = Math.max(maxBindings, params.length); return instrument(target.bind(...params)); };
    if (['first', 'all', 'run', 'raw'].includes(property)) return (...args) => { calls++; statements++; return target[property](...args); };
    return Reflect.get(target, property);
  } });
  env.DB.prepare = sql => instrument(originalPrepare(sql));
  env.DB.batch = async items => { calls++; statements += items.length; return originalBatch(items); };
  const result = ok(await call(worker, env, '/v1/bootstrap'));
  assert.equal(result.servers.length, 20);
  assert.equal(result.channels.length, 400);
  assert.ok(result.servers.every(item => item.memberCount === 100));
  assert.ok(calls < 40, `Expected headroom below 50 D1 calls, got ${calls}`);
  assert.ok(statements < 40, `Expected batched, bounded bootstrap SQL, got ${statements}`);
  assert.ok(maxBindings <= 100, `Exceeded D1 binding limit: ${maxBindings}`);
  const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM member_roles WHERE user_id=?').all('alice');
  assert.ok(plan.some(row => /SEARCH.*member_roles.*user_id/.test(row.detail)), JSON.stringify(plan));
});
