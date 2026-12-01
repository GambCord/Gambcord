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
const ok = response => { assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data; };
const post = (path, body, uid = 'alice', method = 'POST') => call(worker, env, path, { uid, method, body });
const get = (path, uid = 'alice') => call(worker, env, path, { uid });
const send = (channel, uid = 'alice', body = 'A group message', media) => post(`/v1/channels/${channel}/messages`, { id: crypto.randomUUID(), body, ...(media ? { media } : {}) }, uid);
const cooldown = (uid = 'alice') => env.DB.sqlite.prepare('UPDATE user_limits SET last_send_at=0,send_count=0 WHERE uid=?').run(uid);
function seedUsers(...ids) {
  const insert = env.DB.sqlite.prepare('INSERT OR IGNORE INTO users(uid,handle,display_name,color,created_at) VALUES(?,?,?,?,?)');
  ids.forEach((id, i) => insert.run(id, id, id, '#8b7dff', i + 1));
}
function seedFriends(owner, ...ids) {
  const insert = env.DB.sqlite.prepare("INSERT INTO friendships(user_low,user_high,requester_id,status,created_at,updated_at) VALUES(?,?,?,'accepted',1,1)");
  for (const id of ids) insert.run(...[owner, id].sort(), owner);
}
function seedGroup(id, owner, members) {
  const db = env.DB.sqlite;
  db.prepare("INSERT INTO channels(id,server_id,kind,name,description,created_at) VALUES(?,NULL,'dm',?,'Private group',1)").run(id, id);
  db.prepare("INSERT INTO channel_extras(channel_id,type,owner_id,created_at) VALUES(?,'group',?,1)").run(id, owner);
  members.forEach((uid, i) => {
    db.prepare('INSERT INTO dm_members(channel_id,user_id) VALUES(?,?)').run(id, uid);
    db.prepare('INSERT INTO group_member_order(channel_id,user_id,joined_at) VALUES(?,?,?)').run(id, uid, i + 1);
  });
}
function beforeMutation(action, predicate = statements => statements[0]?.sql.includes('INSERT INTO mutation_guards')) {
  const original = env.DB.batch.bind(env.DB);
  let fired = false;
  env.DB.batch = async statements => {
    if (!fired && predicate(statements)) { fired = true; await action(); }
    return original(statements);
  };
  return () => { env.DB.batch = original; assert.equal(fired, true, 'Expected to inject the concurrent mutation'); };
}
async function smallGroup(ids = ['bob', 'charlie']) {
  seedUsers('alice', ...ids);
  seedFriends('alice', ...ids);
  return ok(await post('/v1/groups', { name: 'Raid party', friendIds: ids })).group;
}

test('v4 migration preserves v3 channels, messages, roles and media without rebuilding channels', async () => {
  env.DB.close(); env.DB = new TestD1(new URL('./fixtures/v1-schema.sql', import.meta.url));
  const schema = readFileSync(new URL('../backend/schema.sql', import.meta.url), 'utf8');
  const db = env.DB.sqlite;
  db.exec(schema.split('-- GambCord v4 adds kinds')[0]);
  seedUsers('alice', 'bob');
  db.exec(`INSERT INTO servers(id,name,icon,color,owner_id,created_at) VALUES('old_server','Old server','G','#8b7dff','alice',1);
    INSERT INTO memberships(server_id,user_id,joined_at) VALUES('old_server','alice',1),('old_server','bob',2);
    INSERT INTO channels(id,server_id,kind,name,description,created_at) VALUES('old_channel','old_server','text','general','Existing history',1);
    INSERT INTO messages(id,channel_id,author_id,author_handle,author_name,author_color,body,created_at) VALUES('old_message','old_channel','bob','bob','Bob','#8b7dff','Preserved history',2);
    INSERT INTO message_media(message_id,media_json) VALUES('old_message','{"kind":"image","url":"https://images.example.com/a.png"}');
    UPDATE app_state SET value=1 WHERE key='messages';`);
  const tableSQL = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='channels'").get().sql;
  db.exec(schema); db.exec(schema);
  assert.equal(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='channels'").get().sql, tableSQL);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const page = ok(await get('/v1/channels/old_channel/messages'));
  assert.equal(page.messages[0].body, 'Preserved history');
  assert.equal(page.messages[0].media.kind, 'image');
  const voice = ok(await post('/v1/servers/old_server/channels', { name: 'party-voice', kind: 'voice' })).channel;
  assert.equal(voice.kind, 'voice');
  assert.equal(db.prepare('SELECT kind FROM channels WHERE id=?').get(voice.id).kind, 'text');
  assert.equal(ok(await get('/v1/servers/old_server')).roles.filter(role => role.isEveryone).length, 1);
  assert.equal(db.prepare("SELECT value FROM app_state WHERE key='messages'").get().value, 1);
});

test('dedicated server voice channels use channel permissions and reject text operations', async () => {
  const { server } = await setupTwoMembers(worker, env);
  const voice = ok(await post(`/v1/servers/${server.id}/channels`, { name: 'squad-voice', kind: 'voice' })).channel;
  const text = ok(await post(`/v1/servers/${server.id}/channels`, { name: 'squad-text' })).channel;
  assert.equal(text.kind, 'text');
  assert.equal(ok(await get('/v1/bootstrap')).channels.find(row => row.id === voice.id).kind, 'voice');
  assert.equal((await get(`/v1/channels/${voice.id}/messages`)).data.error.code, 'voice_channel_only');
  assert.equal((await send(voice.id)).data.error.code, 'voice_channel_only');
  assert.equal((await post(`/v1/channels/${voice.id}/messages/unknown_message/reactions`, { emoji: '🎮', active: true })).data.error.code, 'voice_channel_only');
  assert.equal((await post(`/v1/servers/${server.id}/channels`, { name: 'bad-kind', kind: 'group' })).status, 400);
  assert.equal((await post(`/v1/servers/${server.id}/channels`, { name: 'not-allowed', kind: 'voice' }, 'bob')).status, 403);
  const state = ok(await get(`/v1/servers/${server.id}`));
  const everyone = state.roles.find(role => role.isEveryone);
  ok(await post(`/v1/channels/${voice.id}/permissions`, { overrides: [{ roleId: everyone.id, allow: [], deny: ['viewChannel'] }] }, 'alice', 'PUT'));
  assert.equal(ok(await get('/v1/bootstrap', 'bob')).channels.some(row => row.id === voice.id), false);
  assert.equal((await get(`/v1/channels/${voice.id}/messages`, 'bob')).status, 403);
  assert.equal(state.members.every(member => typeof member.voiceMuted === 'boolean'), true);
});

test('mute revision migration preserves counters, tracks legacy first-unmute and safely cascades on removal', async () => {
  const { server } = await setupTwoMembers(worker, env), db = env.DB.sqlite;
  const schema = readFileSync(new URL('../backend/schema.sql', import.meta.url), 'utf8');
  const globalRevision = () => db.prepare('SELECT auth_revision AS n FROM server_settings WHERE server_id=?').get(server.id).n;
  const muteRevision = () => db.prepare('SELECT revision AS n FROM server_voice_revisions WHERE server_id=?').get(server.id)?.n ?? 0;
  const mute = () => db.prepare('INSERT OR IGNORE INTO server_voice_mutes(server_id,user_id,by_id,created_at) VALUES(?,?,?,1)').run(server.id, 'bob', 'alice');
  const unmute = () => db.prepare('DELETE FROM server_voice_mutes WHERE server_id=? AND user_id=?').run(server.id, 'bob');
  const baseline = globalRevision();
  mute(); assert.equal(globalRevision(), baseline + 1); assert.equal(muteRevision(), 1);
  mute(); assert.equal(globalRevision(), baseline + 1); assert.equal(muteRevision(), 1);
  unmute(); assert.equal(globalRevision(), baseline + 2); assert.equal(muteRevision(), 2);
  unmute(); assert.equal(globalRevision(), baseline + 2); assert.equal(muteRevision(), 2);
  mute(); db.exec(schema); db.exec(schema);
  assert.equal(globalRevision(), baseline + 3); assert.equal(muteRevision(), 3);
  // Simulate an already-muted deployment without any historical mute counter.
  // Migration seeds zero and records the first subsequent unmute correctly.
  db.prepare('DELETE FROM server_voice_revisions WHERE server_id=?').run(server.id);
  db.exec(schema); assert.equal(muteRevision(), 0);
  const upgradedBaseline = globalRevision();
  unmute(); assert.equal(globalRevision() - muteRevision(), upgradedBaseline);
  mute(); assert.equal(globalRevision() - muteRevision(), upgradedBaseline);
  db.prepare('DELETE FROM memberships WHERE server_id=? AND user_id=?').run(server.id, 'bob');
  assert.equal(globalRevision() - muteRevision(), upgradedBaseline + 1, 'A kick remains an access revision');
  db.prepare('INSERT INTO memberships(server_id,user_id,joined_at) VALUES(?,?,1)').run(server.id, 'bob'); mute();
  db.prepare('DELETE FROM servers WHERE id=?').run(server.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM server_voice_revisions').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM server_voice_mutes').get().n, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('friend groups isolate membership and expose public profiles separately from one-to-one DMs', async () => {
  const group = await smallGroup(); seedUsers('outsider');
  assert.equal(group.memberCount, 3); assert.equal(group.ownerId, 'alice');
  assert.equal(group.members.some(member => 'email' in member || 'email_hash' in member), false);
  const created = ok(await send(group.id));
  assert.equal(ok(await get(`/v1/channels/${group.id}/messages`, 'bob')).messages[0].id, created.message.id);
  assert.equal((await get(`/v1/groups/${group.id}`, 'outsider')).status, 403);
  assert.equal((await get(`/v1/channels/${group.id}/messages`, 'outsider')).status, 403);
  assert.equal((await send(group.id, 'outsider')).status, 403);
  ok(await post('/v1/dms', { handle: 'bob' }));
  const boot = ok(await get('/v1/bootstrap'));
  assert.equal(boot.groups.length, 1); assert.equal(boot.dms.length, 1);
  assert.equal(boot.channels.filter(channel => channel.kind === 'group').length, 1);
  assert.equal(boot.channels.filter(channel => channel.kind === 'dm').length, 1);
  assert.deepEqual(ok(await get('/v1/bootstrap', 'outsider')).groups, []);
  assert.equal(env.DB.sqlite.prepare('SELECT kind FROM channels WHERE id=?').get(group.id).kind, 'dm');
});

test('only owners invite accepted friends and blocking any existing member stops invitations', async () => {
  const group = await smallGroup(['bob']); seedUsers('charlie', 'dana', 'erin');
  assert.equal((await post(`/v1/groups/${group.id}/members`, { userIds: ['charlie'] })).status, 409);
  ok(await post('/v1/friends', { userId: 'charlie' }));
  assert.equal((await post(`/v1/groups/${group.id}/members`, { userIds: ['charlie'] })).status, 409);
  ok(await post('/v1/friends/alice', { action: 'accept' }, 'charlie'));
  assert.equal((await post(`/v1/groups/${group.id}/members`, { userIds: ['charlie'] }, 'bob')).status, 403);
  seedFriends('alice', 'dana', 'erin');
  ok(await post('/v1/blocks', { userId: 'bob' }, 'dana'));
  assert.equal((await post(`/v1/groups/${group.id}/members`, { userIds: ['charlie', 'dana'] })).status, 409);
  assert.equal(ok(await get(`/v1/groups/${group.id}`)).group.memberCount, 2);
  ok(await post(`/v1/groups/${group.id}/members`, { userIds: ['charlie'] }));
  ok(await post('/v1/friends/erin', { action: 'remove' }));
  assert.equal((await post(`/v1/groups/${group.id}/members`, { userIds: ['erin'] })).status, 409);
  ok(await post('/v1/friends/bob', { action: 'remove' }));
  assert.equal(ok(await get(`/v1/groups/${group.id}`, 'bob')).group.memberCount, 3);
  assert.equal((await post(`/v1/groups/${group.id}`, { name: 'Hijacked' }, 'bob', 'PATCH')).status, 403);
  assert.equal(ok(await post(`/v1/groups/${group.id}`, { name: 'New group name' }, 'alice', 'PATCH')).group.name, 'New group name');
});

test('group member cap is atomic under two concurrent last-slot invitations', async () => {
  const initial = Array.from({ length: 8 }, (_, i) => `friend_${i}`), extra = ['extra_one', 'extra_two'];
  seedUsers('alice', ...initial, ...extra); seedFriends('alice', ...initial, ...extra);
  const group = ok(await post('/v1/groups', { name: 'Almost full', friendIds: initial })).group;
  const results = await Promise.all(extra.map(uid => post(`/v1/groups/${group.id}/members`, { userIds: [uid] })));
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  assert.equal(ok(await get(`/v1/groups/${group.id}`)).group.memberCount, 10);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM mutation_guards').get().n, 0);
  assert.equal((await post('/v1/groups', { name: 'Duplicate', friendIds: ['friend_0', 'friend_0'] })).status, 400);
  assert.equal((await post('/v1/groups', { name: 'Empty', friendIds: [] })).status, 400);
  assert.equal((await post('/v1/groups', { name: 'Self', friendIds: ['alice'] })).status, 400);
});

test('group ownership transfers in join order and final leave archives history with no cascade', async () => {
  const group = await smallGroup();
  const message = ok(await send(group.id)).message;
  const left = ok(await post(`/v1/groups/${group.id}/members/alice`, undefined, 'alice', 'DELETE'));
  assert.equal(left.left, true); assert.equal(left.group, null);
  const transferred = ok(await get(`/v1/groups/${group.id}`, 'bob')).group;
  assert.equal(transferred.ownerId, 'bob'); assert.equal(transferred.memberCount, 2);
  assert.equal((await get(`/v1/groups/${group.id}`)).status, 403);
  assert.equal(ok(await get('/v1/bootstrap')).groups.length, 0);
  ok(await post(`/v1/groups/${group.id}/members/charlie`, undefined, 'bob', 'DELETE'));
  assert.equal((await get(`/v1/groups/${group.id}`, 'charlie')).status, 403);
  ok(await post(`/v1/groups/${group.id}/members/bob`, undefined, 'bob', 'DELETE'));
  assert.equal(env.DB.sqlite.prepare('SELECT archived FROM channel_extras WHERE channel_id=?').get(group.id).archived, 1);
  assert.equal(env.DB.sqlite.prepare('SELECT body FROM messages WHERE id=?').get(message.id).body, 'A group message');
  assert.equal(env.DB.sqlite.prepare("SELECT value FROM app_state WHERE key='messages'").get().value, 1);
  assert.equal((await get(`/v1/channels/${group.id}/messages`, 'bob')).status, 403);
});

test('owned and joined group limits reject new groups and archive releases the owner slot', async () => {
  seedUsers('alice', 'bob'); seedFriends('alice', 'bob');
  const groups = [];
  for (let i = 0; i < 5; i++) groups.push(ok(await post('/v1/groups', { name: `Group ${i}`, friendIds: ['bob'] })).group);
  assert.equal((await post('/v1/groups', { name: 'Too many', friendIds: ['bob'] })).status, 409);
  ok(await post(`/v1/groups/${groups[0].id}/members/bob`, undefined, 'alice', 'DELETE'));
  ok(await post(`/v1/groups/${groups[0].id}/members/alice`, undefined, 'alice', 'DELETE'));
  assert.equal(ok(await post('/v1/groups', { name: 'A free slot', friendIds: ['bob'] })).group.memberCount, 2);
  seedUsers('charlie', 'owner_one', 'owner_two', 'owner_three', 'owner_four'); seedFriends('charlie', 'bob');
  const owners = ['owner_one', 'owner_two', 'owner_three'];
  for (let i = 0; i < 15; i++) seedGroup(`joined_group_${i}`, owners[Math.floor(i / 5)], [owners[Math.floor(i / 5)], 'bob']);
  assert.equal((await post('/v1/groups', { name: 'Joined cap', friendIds: ['bob'] }, 'charlie')).status, 409);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM dm_members m JOIN channel_extras x ON x.channel_id=m.channel_id WHERE m.user_id='bob' AND x.type='group' AND x.archived=0").get().n, 20);
});

test('ownership handoff chooses the oldest eligible member and rechecks the final owner slot atomically', async () => {
  const group = await smallGroup(); seedUsers('other_member');
  for (let i = 0; i < 5; i++) {
    seedGroup(`bob_owned_${i}`, 'bob', ['bob', 'other_member']);
    seedGroup(`charlie_owned_${i}`, 'charlie', ['charlie', 'other_member']);
  }
  let refused = await post(`/v1/groups/${group.id}/members/alice`, undefined, 'alice', 'DELETE');
  assert.equal(refused.status, 409); assert.equal(refused.data.error.code, 'group_owner_limit');
  assert.equal(ok(await get(`/v1/groups/${group.id}`)).group.ownerId, 'alice');
  // Charlie frees a slot. Fill it in a different group after the leave request
  // reads capacity but before its transaction starts.
  env.DB.sqlite.prepare("UPDATE channel_extras SET archived=1 WHERE channel_id='charlie_owned_4'").run();
  const restore = beforeMutation(() => seedGroup('charlie_raced_slot', 'charlie', ['charlie', 'other_member']));
  refused = await post(`/v1/groups/${group.id}/members/alice`, undefined, 'alice', 'DELETE'); restore();
  assert.equal(refused.status, 409);
  assert.equal(ok(await get(`/v1/groups/${group.id}`)).group.memberCount, 3);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM mutation_guards').get().n, 0);
  env.DB.sqlite.prepare("UPDATE channel_extras SET archived=1 WHERE channel_id='charlie_raced_slot'").run();
  ok(await post(`/v1/groups/${group.id}/members/alice`, undefined, 'alice', 'DELETE'));
  assert.equal(ok(await get(`/v1/groups/${group.id}`, 'charlie')).group.ownerId, 'charlie');
  for (const uid of ['bob', 'charlie']) assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM channel_extras WHERE owner_id=? AND type='group' AND archived=0").get(uid).n, 5);
});

test('group writes recheck membership, friendship and blocks inside their atomic transaction', async () => {
  const group = await smallGroup(['bob']); seedUsers('charlie'); seedFriends('alice', 'charlie');
  let restore = beforeMutation(() => env.DB.sqlite.prepare('DELETE FROM dm_members WHERE channel_id=? AND user_id=?').run(group.id, 'bob'));
  const rejected = await send(group.id, 'bob', 'Removed members cannot write'); restore();
  assert.equal(rejected.status, 403); assert.equal(rejected.data.error.code, 'conversation_changed');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
  restore = beforeMutation(() => env.DB.sqlite.prepare("DELETE FROM friendships WHERE user_low='alice' AND user_high='charlie'").run(), statements => statements[0]?.sql.includes('WITH candidates'));
  assert.equal((await post(`/v1/groups/${group.id}/members`, { userIds: ['charlie'] })).status, 409); restore();
  seedFriends('alice', 'charlie');
  restore = beforeMutation(() => env.DB.sqlite.prepare("INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('charlie','alice',1)").run(), statements => statements[0]?.sql.includes('WITH candidates'));
  assert.equal((await post(`/v1/groups/${group.id}/members`, { userIds: ['charlie'] })).status, 409); restore();
  assert.equal(ok(await get(`/v1/groups/${group.id}`)).group.memberCount, 1);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM mutation_guards').get().n, 0);
});

test('group access revoked during a Firebase read cannot return group history', async () => {
  const group = await smallGroup(['bob']); ok(await send(group.id));
  google.onRead = async () => { env.DB.sqlite.prepare('DELETE FROM dm_members WHERE channel_id=? AND user_id=?').run(group.id, 'bob'); };
  assert.equal((await get(`/v1/channels/${group.id}/messages`, 'bob')).status, 403);
});

test('blocking unfriends atomically and denies private contact in both directions without exposing who blocked whom', async () => {
  seedUsers('alice', 'bob'); seedFriends('alice', 'bob');
  const dm = ok(await post('/v1/dms', { handle: 'bob' })).channel;
  const message = ok(await send(dm.id)).message;
  const blocked = ok(await post('/v1/blocks', { userId: 'bob' }));
  assert.equal(blocked.blocked[0].id, 'bob'); assert.equal(blocked.privacyRevision, 1);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM friendships').get().n, 0);
  assert.equal(ok(await get('/v1/profiles/bob')).relationship, 'blocked');
  assert.equal(ok(await get('/v1/profiles/alice', 'bob')).relationship, 'none');
  for (const [uid, other] of [['alice', 'bob'], ['bob', 'alice']]) {
    assert.equal((await post('/v1/friends', { userId: other }, uid)).status, 403);
    assert.equal((await post('/v1/dms', { handle: other }, uid)).status, 403);
    assert.equal((await get(`/v1/channels/${dm.id}/messages`, uid)).status, 403);
    assert.equal((await send(dm.id, uid)).status, 403);
    assert.equal(ok(await get('/v1/bootstrap', uid)).dms.length, 0);
  }
  assert.equal((await post(`/v1/channels/${dm.id}/messages/${message.id}`, { body: 'Blocked edit' }, 'alice', 'PATCH')).status, 403);
  ok(await post('/v1/blocks/bob', undefined, 'alice', 'DELETE'));
  assert.equal(ok(await get('/v1/friends')).friends.length, 0);
  assert.equal(ok(await get(`/v1/channels/${dm.id}/messages`)).messages[0].id, message.id);
  assert.equal((await post('/v1/blocks', { userId: 'alice' })).status, 400);
});

test('shared messages redact blocked content, media and reactions without poisoning shared Firebase snapshots', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const sent = ok(await send(channel.id, 'bob', 'Private from a blocked author', { kind: 'gif', url: 'https://media.giphy.com/media/test/giphy.gif' })).message;
  ok(await post(`/v1/channels/${channel.id}/messages/${sent.id}/reactions`, { emoji: '🎮', active: true }));
  const original = ok(await get(`/v1/channels/${channel.id}/messages`));
  ok(await post('/v1/blocks', { userId: 'bob' }));
  const hidden = ok(await get(`/v1/channels/${channel.id}/messages?knownRevision=${original.revision}&knownPrivacyRevision=${original.privacyRevision}`));
  assert.equal(hidden.unchanged, false); assert.equal(hidden.privacyRevision, 1);
  assert.equal(hidden.messages[0].blocked, true); assert.equal(hidden.messages[0].body, '');
  assert.equal(hidden.messages[0].media, null); assert.deepEqual(hidden.messages[0].reactions, []);
  assert.equal((await post(`/v1/channels/${channel.id}/messages/${sent.id}/reactions`, { emoji: '🎮', active: false })).status, 403);
  const publicView = ok(await get(`/v1/channels/${channel.id}/messages`, 'bob'));
  assert.equal(publicView.messages[0].body, 'Private from a blocked author');
  assert.equal(publicView.messages[0].media.kind, 'gif');
  assert.equal(publicView.messages[0].reactions[0].count, 1);
  assert.equal(JSON.stringify([...google.documents.values()]).includes('Private from a blocked author'), true);
  assert.equal(JSON.stringify([...google.documents.values()]).includes('"blocked":true'), false);
  assert.equal(ok(await get(`/v1/channels/${channel.id}/messages?knownRevision=${hidden.revision}&knownPrivacyRevision=1`)).unchanged, true);
  ok(await post('/v1/blocks/bob', undefined, 'alice', 'DELETE'));
  const restored = ok(await get(`/v1/channels/${channel.id}/messages?knownRevision=${hidden.revision}&knownPrivacyRevision=1`));
  assert.equal(restored.unchanged, false); assert.equal(restored.privacyRevision, 2);
  assert.equal(restored.messages[0].body, 'Private from a blocked author');
});

test('a block made while a Firebase response is pending redacts shared content and revokes private reads', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  ok(await send(channel.id, 'bob', 'Do not reveal after block'));
  google.onRead = async () => { env.DB.sqlite.prepare("INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('alice','bob',1)").run(); };
  assert.equal(ok(await get(`/v1/channels/${channel.id}/messages`)).messages[0].blocked, true);
  google.onRead = null; ok(await post('/v1/blocks/bob', undefined, 'alice', 'DELETE'));
  const bobHandle = ok(await get('/v1/profiles/bob')).profile.handle;
  const dm = ok(await post('/v1/dms', { handle: bobHandle })).channel;
  cooldown('bob'); ok(await send(dm.id, 'bob', 'Private conversation'));
  google.onRead = async () => { env.DB.sqlite.prepare("INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('bob','alice',1)").run(); };
  assert.equal((await get(`/v1/channels/${dm.id}/messages`)).status, 403);
});

test('a block raced with DM creation, message sending or a reaction cannot commit private contact', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const bob = ok(await get('/v1/profiles/bob')).profile;
  let restore = beforeMutation(() => env.DB.sqlite.prepare("INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('bob','alice',1)").run(), statements => statements[0]?.sql.includes('INSERT OR IGNORE INTO channels'));
  assert.equal((await post('/v1/dms', { handle: bob.handle })).status, 403); restore();
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM channels WHERE kind='dm'").get().n, 0);
  env.DB.sqlite.prepare('DELETE FROM user_blocks').run();
  const dm = ok(await post('/v1/dms', { handle: bob.handle })).channel;
  restore = beforeMutation(() => env.DB.sqlite.prepare("INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('bob','alice',2)").run());
  assert.equal((await send(dm.id)).status, 403); restore();
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM messages WHERE channel_id=?').get(dm.id).n, 0);
  env.DB.sqlite.prepare('DELETE FROM user_blocks').run();
  const sent = ok(await send(channel.id, 'bob')).message; cooldown();
  restore = beforeMutation(() => env.DB.sqlite.prepare("INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('alice','bob',3)").run());
  assert.equal((await post(`/v1/channels/${channel.id}/messages/${sent.id}/reactions`, { emoji: '🎮', active: true })).status, 403); restore();
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM message_reactions').get().n, 0);
});

test('a block during reaction mirroring cannot expose the blocked author reaction response', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  const message = ok(await send(channel.id, 'bob')).message;
  google.onWrite = async () => env.DB.sqlite.prepare("INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('alice','bob',1)").run();
  const response = await post(`/v1/channels/${channel.id}/messages/${message.id}/reactions`, { emoji: '🎮', active: true });
  assert.equal(response.status, 403); assert.equal(response.data.error.code, 'contact_unavailable');
  assert.equal('reactions' in response.data, false);
  assert.deepEqual(ok(await get(`/v1/channels/${channel.id}/messages`)).messages[0].reactions, []);
});

test('the block cap preserves an unblocked friendship and repeated block/unblock is idempotent', async () => {
  const ids = Array.from({ length: 101 }, (_, i) => `blocked_${i}`); seedUsers('alice', ...ids);
  const insert = env.DB.sqlite.prepare("INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('alice',?,1)");
  ids.slice(0, 100).forEach(id => insert.run(id)); seedFriends('alice', ids[100]);
  const refused = await post('/v1/blocks', { userId: ids[100] });
  assert.equal(refused.status, 409); assert.equal(refused.data.error.code, 'block_limit');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM friendships').get().n, 1);
  const same = ok(await post('/v1/blocks', { userId: ids[0] }));
  assert.equal(same.blocked.length, 100); assert.equal(same.privacyRevision, 100);
  assert.equal(same.blocked.some(profile => 'email' in profile || 'email_hash' in profile), false);
  const removed = ok(await post(`/v1/blocks/${ids[0]}`, undefined, 'alice', 'DELETE'));
  assert.equal(removed.privacyRevision, 101);
  assert.equal(ok(await post(`/v1/blocks/${ids[0]}`, undefined, 'alice', 'DELETE')).privacyRevision, 101);
  assert.equal(ok(await post('/v1/blocks', { userId: ids[100] })).blocked.length, 100);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM friendships').get().n, 0);
});

test('bootstrap remains within free D1 call and parameter limits with 20 groups, 50 DMs and 100 blocks', async () => {
  seedUsers('alice');
  const owners = ['owner_one', 'owner_two', 'owner_three', 'owner_four']; seedUsers(...owners);
  for (let i = 0; i < 20; i++) {
    const others = Array.from({ length: 8 }, (_, j) => `member_${i}_${j}`); seedUsers(...others);
    const owner = owners[Math.floor(i / 5)]; seedGroup(`full_group_${i}`, owner, [owner, 'alice', ...others]);
  }
  const db = env.DB.sqlite;
  for (let i = 0; i < 50; i++) {
    const uid = `direct_${i}`, id = `direct_channel_${i}`; seedUsers(uid);
    db.prepare("INSERT INTO channels(id,server_id,kind,name,description,dm_key,created_at) VALUES(?,NULL,'dm','Direct','',?,1)").run(id, JSON.stringify(['alice', uid].sort()));
    db.prepare('INSERT INTO dm_members(channel_id,user_id) VALUES(?,?),(?,?)').run(id, 'alice', id, uid);
  }
  for (let i = 0; i < 100; i++) { const uid = `blocked_${i}`; seedUsers(uid); db.prepare("INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('alice',?,1)").run(uid); }
  let calls = 0, statements = 0, maxBindings = 0;
  const originalPrepare = env.DB.prepare.bind(env.DB), originalBatch = env.DB.batch.bind(env.DB);
  const instrument = statement => new Proxy(statement, { get(target, property) {
    if (property === 'bind') return (...params) => { maxBindings = Math.max(maxBindings, params.length); return instrument(target.bind(...params)); };
    if (['first', 'all', 'run', 'raw'].includes(property)) return (...args) => { calls++; statements++; return target[property](...args); };
    return Reflect.get(target, property);
  } });
  env.DB.prepare = sql => instrument(originalPrepare(sql));
  env.DB.batch = async items => { calls++; statements += items.length; return originalBatch(items); };
  const boot = ok(await get('/v1/bootstrap'));
  assert.equal(boot.groups.length, 20); assert.equal(boot.dms.length, 50); assert.equal(boot.blocked.length, 100);
  assert.equal(boot.channels.length, 70);
  assert.ok(calls < 40, `Expected headroom below 50 D1 calls; got ${calls}`);
  assert.ok(statements < 45, `Expected bounded bootstrap SQL; got ${statements}`);
  assert.ok(maxBindings <= 100, `Exceeded D1 binding cap: ${maxBindings}`);
});
