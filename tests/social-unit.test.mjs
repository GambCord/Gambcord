import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TestD1 } from './d1-adapter.mjs';
import {
  saveSocialProfile, getPublicProfile, listFriends, requestFriend, respondFriend,
  removeFriend, enrichProfiles, FRIEND_LIMIT, OUTGOING_REQUEST_LIMIT, INCOMING_REQUEST_LIMIT
} from '../backend/src/social.js';
import { validateMedia, validatePublicImageUrl, validatePublicUrl } from '../backend/src/media.js';

const extensionSchema = readFileSync(new URL('../backend/social-schema.sql', import.meta.url), 'utf8');
function fixture(t, count = 3) {
  const DB = new TestD1();
  DB.sqlite.exec(extensionSchema);
  t.after(() => DB.close());
  const users = [];
  for (let i = 0; i < count; i++) {
    const user = { uid: `user_${i}`, handle: `person_${i}`, display_name: `Person ${i}`, color: '#9385ff', created_at: 1000 + i };
    DB.sqlite.prepare('INSERT INTO users(uid,handle,display_name,color,created_at) VALUES(?,?,?,?,?)')
      .run(user.uid, user.handle, user.display_name, user.color, user.created_at);
    users.push(user);
  }
  return { env: { DB }, users };
}
const errorIs = (status, code) => error => error.status === status && (!code || error.code === code);
function seedRelation(DB, first, second, status = 'accepted', requester = first) {
  const [low, high] = [first, second].sort();
  DB.sqlite.prepare('INSERT INTO friendships(user_low,user_high,requester_id,status,created_at,updated_at) VALUES(?,?,?,?,?,?)')
    .run(low, high, requester, status, 10, 10);
}

test('social migration is additive and safe to apply twice', t => {
  const { env, users } = fixture(t);
  env.DB.sqlite.exec(extensionSchema);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM users').get().n, users.length);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM friendships').get().n, 0);
});

test('profile edits preserve omissions and can only update authenticated account', async t => {
  const { env, users: [alice, bob] } = fixture(t);
  const saved = await saveSocialProfile(env, alice, {
    id: bob.uid, uid: bob.uid, bio: 'A small community.\nA good conversation.',
    avatarUrl: 'https://images.example.com/avatar.png', bannerUrl: 'https://images.unsplash.com/photo-123?auto=format', effect: 'orbit'
  });
  assert.equal(saved.user.id, alice.uid);
  assert.equal(saved.user.handle, alice.handle);
  assert.equal(saved.user.effect, 'orbit');
  assert.equal((await getPublicProfile(env, bob.uid, alice.uid)).profile.bio, '');
  const changed = await saveSocialProfile(env, alice, { displayName: 'Alice', color: '#abcdef' });
  assert.equal(changed.user.bio, saved.user.bio);
  assert.equal(changed.user.avatarUrl, saved.user.avatarUrl);
  assert.equal(changed.user.effect, 'orbit');
  assert.equal(changed.user.createdAt, alice.created_at);
  assert.equal((await getPublicProfile(env, alice.uid, alice.uid)).relationship, 'self');
  assert.equal('email' in changed.user, false);
  const cleared = await saveSocialProfile(env, alice, { bio: '', avatarUrl: '', bannerUrl: '', effect: 'none' });
  assert.equal(cleared.user.bio, '');
  assert.equal(cleared.user.avatarUrl, '');
  assert.equal(cleared.user.bannerUrl, '');
});

test('invalid profile fields and duplicate handles cannot partially update profile', async t => {
  const { env, users: [alice, bob] } = fixture(t);
  await saveSocialProfile(env, alice, { bio: 'Original' });
  await assert.rejects(saveSocialProfile(env, alice, { handle: bob.handle, bio: 'Changed' }), errorIs(409, 'handle_taken'));
  assert.equal((await getPublicProfile(env, alice.uid, bob.uid)).profile.bio, 'Original');
  for (const body of [{ bio: 'x'.repeat(301) }, { effect: 'custom<script>' }, { avatarUrl: 'http://example.com/a.png' }, { bannerUrl: 'https://example.com/a.svg' }])
    await assert.rejects(saveSocialProfile(env, alice, body), errorIs(400));
});

test('known-UID profile lookup hides disabled accounts', async t => {
  const { env, users: [alice, bob] } = fixture(t);
  env.DB.sqlite.prepare('UPDATE users SET disabled=1 WHERE uid=?').run(bob.uid);
  await assert.rejects(getPublicProfile(env, bob.uid, alice.uid), errorIs(404));
  await assert.rejects(requestFriend(env, alice, { handle: bob.handle }), errorIs(404));
});

test('profile enrichment chunks larger member lists and preserves base identity', async t => {
  const { env, users } = fixture(t, 162);
  await saveSocialProfile(env, users[160], { bio: 'Last chunk', effect: 'sparkle' });
  const originalPrepare = env.DB.prepare.bind(env.DB);
  const bindings = [];
  env.DB.prepare = sql => {
    if (sql.includes('FROM user_profiles WHERE uid IN')) bindings.push((sql.match(/\?/g) || []).length);
    return originalPrepare(sql);
  };
  const enriched = await enrichProfiles(env, users);
  assert.deepEqual(bindings, [75, 75, 12]);
  assert.equal(enriched[160].id, users[160].uid);
  assert.equal(enriched[160].bio, 'Last chunk');
  assert.equal(enriched[0].effect, 'none');
  assert.deepEqual(await enrichProfiles(env, []), []);
});

test('friend requests are persistent, directional, and never accept themselves', async t => {
  const { env, users: [alice, bob, carol] } = fixture(t);
  const first = await requestFriend(env, alice, { handle: bob.handle.toUpperCase() });
  assert.equal(first.relationship, 'outgoing');
  assert.equal((await getPublicProfile(env, alice.uid, bob.uid)).relationship, 'incoming');
  assert.equal((await listFriends(env, alice.uid)).outgoing[0].id, bob.uid);
  assert.equal((await listFriends(env, bob.uid)).incoming[0].id, alice.uid);
  assert.equal((await requestFriend(env, bob, { handle: alice.handle })).relationship, 'incoming');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM friendships').get().n, 1);
  await assert.rejects(respondFriend(env, alice, bob.uid, 'accept'), errorIs(403));
  await assert.rejects(respondFriend(env, carol, alice.uid, 'accept'), errorIs(404));
  assert.equal((await respondFriend(env, bob, alice.uid, 'accept')).relationship, 'friends');
  assert.equal((await listFriends(env, alice.uid)).friends[0].id, bob.uid);
  assert.equal((await listFriends(env, bob.uid)).friends[0].id, alice.uid);
  assert.equal((await listFriends(env, carol.uid)).friends.length, 0);
  assert.equal((await respondFriend(env, bob, alice.uid, 'accept')).relationship, 'friends');
  await assert.rejects(respondFriend(env, alice, bob.uid, 'cancel'), errorIs(403));
  await removeFriend(env, alice, bob.uid);
  assert.equal((await listFriends(env, bob.uid)).friends.length, 0);
});

test('only receiver declines, only sender cancels, and unrelated accounts cannot alter pair', async t => {
  const { env, users: [alice, bob, carol] } = fixture(t);
  await assert.rejects(requestFriend(env, alice, { handle: alice.handle }), errorIs(400));
  await requestFriend(env, alice, { handle: bob.handle });
  await assert.rejects(respondFriend(env, alice, bob.uid, 'decline'), errorIs(403));
  await assert.rejects(respondFriend(env, bob, alice.uid, 'cancel'), errorIs(403));
  await respondFriend(env, carol, alice.uid, 'decline');
  assert.equal((await listFriends(env, bob.uid)).incoming.length, 1);
  await respondFriend(env, bob, alice.uid, 'decline');
  assert.equal((await listFriends(env, alice.uid)).outgoing.length, 0);
  await requestFriend(env, bob, { handle: alice.handle });
  await respondFriend(env, bob, alice.uid, 'cancel');
  assert.equal((await getPublicProfile(env, alice.uid, bob.uid)).relationship, 'none');
  await assert.rejects(respondFriend(env, alice, bob.uid, 'invented'), errorIs(400));
});

test('opposite concurrent friend requests produce one pending row and need explicit acceptance', async t => {
  const { env, users: [alice, bob] } = fixture(t);
  const results = await Promise.all([
    requestFriend(env, alice, { handle: bob.handle }), requestFriend(env, bob, { handle: alice.handle })
  ]);
  assert.deepEqual(results.map(item => item.relationship).sort(), ['incoming', 'outgoing']);
  const stored = env.DB.sqlite.prepare('SELECT * FROM friendships').all();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].status, 'pending');
});

test('outgoing and incoming friend limits are enforced in the atomic insert', async t => {
  const { env, users } = fixture(t, INCOMING_REQUEST_LIMIT + OUTGOING_REQUEST_LIMIT + 5);
  for (let i = 1; i <= OUTGOING_REQUEST_LIMIT; i++) seedRelation(env.DB, users[0].uid, users[i].uid, 'pending');
  await assert.rejects(requestFriend(env, users[0], { handle: users[OUTGOING_REQUEST_LIMIT + 1].handle }), errorIs(409, 'friend_limit'));
  const target = users[OUTGOING_REQUEST_LIMIT + 2];
  for (const sender of users.filter(item => ![users[0].uid, target.uid].includes(item.uid)).slice(0, INCOMING_REQUEST_LIMIT))
    seedRelation(env.DB, sender.uid, target.uid, 'pending');
  await assert.rejects(requestFriend(env, users.at(-1), { handle: target.handle }), errorIs(409, 'friend_limit'));
});

test('friend acceptance rechecks capacity so pending requests cannot exceed friend cap', async t => {
  const { env, users } = fixture(t, FRIEND_LIMIT + 3);
  await requestFriend(env, users[1], { handle: users[0].handle });
  for (let i = 2; i < FRIEND_LIMIT + 2; i++) seedRelation(env.DB, users[0].uid, users[i].uid);
  await assert.rejects(respondFriend(env, users[0], users[1].uid, 'accept'), errorIs(409, 'friend_limit'));
  assert.equal((await listFriends(env, users[0].uid)).friends.length, FRIEND_LIMIT);
  assert.equal((await listFriends(env, users[0].uid)).incoming.length, 1);
  await removeFriend(env, users[0], users[2].uid);
  await respondFriend(env, users[0], users[1].uid, 'accept');
  assert.equal((await listFriends(env, users[0].uid)).friends.length, FRIEND_LIMIT);
});

test('media accepts direct HTTPS images/GIFs/videos with query strings and strips fragments', () => {
  assert.equal(validateMedia(null), null);
  assert.equal(validateMedia(undefined), null);
  assert.deepEqual(validateMedia({ kind: 'gif', url: 'https://media.example.com/cat.GIF?size=400#ignore' }), { kind: 'gif', url: 'https://media.example.com/cat.GIF?size=400' });
  assert.deepEqual(validateMedia({ kind: 'video', url: 'https://media.example.com/clip.webm' }), { kind: 'video', url: 'https://media.example.com/clip.webm' });
  assert.equal(validateMedia({ kind: 'image', url: 'https://images.example.com/photo.webp' }).kind, 'image');
  assert.equal(validatePublicImageUrl('https://avatars.githubusercontent.com/u/123'), 'https://avatars.githubusercontent.com/u/123');
  assert.equal(validatePublicImageUrl(''), '');
});

test('YouTube player URLs are reconstructed only from known exact hosts and valid IDs', () => {
  for (const url of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1&origin=https://evil.example.com',
    'https://youtu.be/dQw4w9WgXcQ?si=tracking', 'https://youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'
  ]) {
    assert.deepEqual(validateMedia({ kind: 'video', url, embedUrl: 'https://evil.example.com/frame' }), {
      kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'
    });
  }
  for (const url of ['https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://youtube.com/watch?v=short', 'https://youtube.com/redirect?url=https://evil.example.com'])
    assert.throws(() => validateMedia({ kind: 'video', url }), errorIs(400, 'invalid_video'));
});

test('Vimeo URLs retain valid unlisted hash without accepting arbitrary player parameters', () => {
  assert.deepEqual(validateMedia({ kind: 'video', url: 'https://vimeo.com/76979871?autoplay=1' }), {
    kind: 'vimeo', url: 'https://vimeo.com/76979871', embedUrl: 'https://player.vimeo.com/video/76979871'
  });
  assert.deepEqual(validateMedia({ kind: 'video', url: 'https://player.vimeo.com/video/76979871?h=abcdef1234&autoplay=1' }), {
    kind: 'vimeo', url: 'https://vimeo.com/76979871/abcdef1234', embedUrl: 'https://player.vimeo.com/video/76979871?h=abcdef1234'
  });
  assert.throws(() => validateMedia({ kind: 'video', url: 'https://player.vimeo.com.evil.example/video/76979871' }), errorIs(400));
  assert.throws(() => validateMedia({ kind: 'video', url: 'https://vimeo.com/00000' }), errorIs(400));
});

test('media rejects executable schemes, private/literal hosts, credentials, ports, controls, and unsupported files', () => {
  for (const url of [
    'javascript:alert(1)', 'data:image/png;base64,aA==', '//images.example.com/a.gif',
    'http://images.example.com/a.gif', 'https://user:password@example.com/a.gif',
    'https://localhost/a.gif', 'https://local.lan/a.gif', 'https://host.internal/a.gif',
    'https://127.0.0.1/a.gif', 'https://2130706433/a.gif', 'https://0x7f000001/a.gif',
    'https://169.254.169.254/a.gif', 'https://[::1]/a.gif', 'https://[2001:db8::1]/a.gif',
    'https://example.com:8080/a.gif', 'https://example.com/a\n.gif', 'https://example.com/a%0d.gif',
    'https://example.com\\@localhost/a.gif', 'https://example.com/' + 'a'.repeat(2048)
  ]) assert.throws(() => validateMedia({ kind: 'gif', url }), errorIs(400), url);
  for (const url of ['https://example.com/a.svg', 'https://media.giphy.com/a.svg', 'https://example.com/image-page'])
    assert.throws(() => validatePublicImageUrl(url), errorIs(400));
  assert.throws(() => validateMedia({ kind: 'gif', url: 'https://giphy.com/gifs/cat' }), errorIs(400, 'invalid_gif'));
  assert.throws(() => validateMedia({ kind: 'video', url: 'https://example.com/player.html' }), errorIs(400));
  assert.throws(() => validateMedia({ kind: 'iframe', url: 'https://example.com/a.mp4' }), errorIs(400));
  assert.throws(() => validateMedia('<iframe src="https://example.com"></iframe>'), errorIs(400));
  assert.equal(validatePublicUrl('https://EXAMPLE.com./a.gif').href, 'https://example.com/a.gif');
});

test('media validation never fetches user-provided URLs', () => {
  const previous = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Media validation must not fetch.'); };
  try {
    assert.equal(validateMedia({ kind: 'video', url: 'https://youtu.be/dQw4w9WgXcQ' }).kind, 'youtube');
    assert.equal(validateMedia({ kind: 'gif', url: 'https://example.com/a.gif' }).kind, 'gif');
  } finally { globalThis.fetch = previous; }
});
