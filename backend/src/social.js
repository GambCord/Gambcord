import { fail, textField, validateHandle, validateColor, validateId, randomId } from './common.js';
import { validatePublicImageUrl } from './media.js';
import { requireContactAllowed } from './blocks.js';
import { artworkChoices, finishArtworkStatements } from './artwork.js';

export const PROFILE_EFFECTS = Object.freeze(['none', 'glow', 'sparkle', 'orbit', 'ringworld', 'los_santos', 'vice_city', 'overworld', 'night_city', 'midnight_run', 'arcade']);
export const FRIEND_LIMIT = 100;
export const OUTGOING_REQUEST_LIMIT = 30;
export const INCOMING_REQUEST_LIMIT = 50;

const PROFILE_SELECT = `SELECT u.*,p.bio,p.avatar_url,p.banner_url,COALESCE(a.effect,p.effect,'none') AS effect,a.avatar_id AS avatar_asset_id,a.banner_id AS banner_asset_id
  FROM users u LEFT JOIN user_profiles p ON p.uid=u.uid LEFT JOIN profile_artwork a ON a.uid=u.uid`;

function actorId(user) { return validateId(typeof user === 'string' ? user : user?.uid ?? user?.id); }
function pair(first, second) { return first < second ? [first, second] : [second, first]; }
function stateOf(row, viewerId, targetId) {
  if (viewerId === targetId) return 'self';
  if (!row) return 'none';
  return row.status === 'accepted' ? 'friends' : row.requester_id === viewerId ? 'outgoing' : 'incoming';
}
async function relationshipRow(env, viewerId, targetId) {
  const [low, high] = pair(viewerId, targetId);
  return env.DB.prepare('SELECT status,requester_id,created_at,updated_at FROM friendships WHERE user_low=? AND user_high=?').bind(low, high).first();
}
async function lookupProfile(env, uid) {
  const row = await env.DB.prepare(`${PROFILE_SELECT} WHERE u.uid=? AND u.disabled=0`).bind(uid).first();
  if (!row) fail(404, 'profile_not_found', 'This profile is not available.');
  return row;
}

export function profileView(row) {
  return {
    id: row.uid ?? row.id ?? row.author_id,
    handle: row.handle ?? row.author_handle,
    displayName: row.display_name ?? row.displayName ?? row.author_name,
    color: row.color ?? row.author_color,
    bio: row.bio ?? '', avatarUrl: row.avatar_url ?? row.avatarUrl ?? '',
    bannerUrl: row.banner_url ?? row.bannerUrl ?? '', effect: row.effect ?? 'none',
    avatarAssetId: row.avatar_asset_id ?? row.avatarAssetId ?? null, bannerAssetId: row.banner_asset_id ?? row.bannerAssetId ?? null,
    createdAt: Number(row.created_at ?? row.createdAt ?? 0)
  };
}

export async function getProfileExtensions(env, ids) {
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && id))];
  const result = new Map();
  // D1 caps bound parameters per query; member/author lists can be larger.
  for (let start = 0; start < unique.length; start += 75) {
    const chunk = unique.slice(start, start + 75);
    const rows = await env.DB.prepare(`SELECT p.*,COALESCE(a.effect,p.effect,'none') AS effect,a.avatar_id AS avatar_asset_id,a.banner_id AS banner_asset_id
      FROM (SELECT * FROM user_profiles WHERE uid IN (${chunk.map(() => '?').join(',')})) p LEFT JOIN profile_artwork a ON a.uid=p.uid`).bind(...chunk).all();
    for (const row of rows.results) result.set(row.uid, row);
  }
  return result;
}

export async function enrichProfiles(env, rows) {
  if (!rows.length) return [];
  const extensions = await getProfileExtensions(env, rows.map(row => row.uid ?? row.id ?? row.author_id));
  return rows.map(row => profileView({ ...row, ...extensions.get(row.uid ?? row.id ?? row.author_id) }));
}

export async function getPublicProfile(env, targetUid, viewerUid) {
  const targetId = validateId(targetUid), viewerId = actorId(viewerUid);
  const target = await lookupProfile(env, targetId);
  const blocked = targetId !== viewerId && await env.DB.prepare('SELECT 1 AS ok FROM user_blocks WHERE blocker_id=? AND blocked_id=?').bind(viewerId, targetId).first();
  const relationship = targetId === viewerId ? 'self' : blocked ? 'blocked' : stateOf(await relationshipRow(env, viewerId, targetId), viewerId, targetId);
  return { profile: profileView(target), relationship };
}

export async function saveSocialProfile(env, user, body) {
  const uid = actorId(user);
  const previous = await lookupProfile(env, uid);
  const handle = validateHandle(body.handle ?? previous.handle);
  const displayName = textField(body.displayName ?? previous.display_name, 'Display name', 1, 40);
  const color = validateColor(body.color ?? previous.color);
  const bio = textField(body.bio ?? previous.bio ?? '', 'Bio', 0, 300);
  const choice = await artworkChoices(env, uid, body);
  const avatarUrl = choice.firstId || body.avatarAssetId === null ? '' : validatePublicImageUrl(body.avatarUrl === undefined ? previous.avatar_url : body.avatarUrl, { name: 'Avatar' });
  const bannerUrl = choice.bannerId || body.bannerAssetId === null ? '' : validatePublicImageUrl(body.bannerUrl === undefined ? previous.banner_url : body.bannerUrl, { name: 'Banner' });
  const effect = body.effect ?? previous.effect ?? 'none';
  if (!PROFILE_EFFECTS.includes(effect)) fail(400, 'invalid_effect', 'Choose one of the available gaming profile effects.');
  const legacyEffect = ['none','glow','sparkle','orbit'].includes(effect) ? effect : 'none';
  const ticket=randomId(),guard=`EXISTS(SELECT 1 FROM mutation_guards WHERE id='${ticket}')`;
  let results;
  try {
    // The caller's authenticated UID is the only account selector. An id/uid
    // supplied inside the request body can never edit another user's profile.
    results = await env.DB.batch([
      env.DB.prepare(`INSERT INTO mutation_guards(id,server_id) SELECT ?,NULL WHERE EXISTS(SELECT 1 FROM users WHERE uid=? AND disabled=0)
        AND ${choice.condition} RETURNING id`).bind(ticket,uid,...choice.values),
      env.DB.prepare(`UPDATE users SET handle=?,display_name=?,color=? WHERE uid=? AND disabled=0 AND ${guard}`).bind(handle, displayName, color, uid),
      env.DB.prepare(`INSERT INTO user_profiles(uid,bio,avatar_url,banner_url,effect,updated_at)
        SELECT ?,?,?,?,?,? WHERE ${guard} ON CONFLICT(uid) DO UPDATE SET bio=excluded.bio,
        avatar_url=excluded.avatar_url,banner_url=excluded.banner_url,effect=excluded.effect,updated_at=excluded.updated_at`)
        .bind(uid, bio, avatarUrl, bannerUrl, legacyEffect, Date.now()),
      env.DB.prepare(`INSERT INTO profile_artwork(uid,avatar_id,banner_id,effect,updated_at) SELECT ?,?,?,?,? WHERE ${guard}
        ON CONFLICT(uid) DO UPDATE SET avatar_id=excluded.avatar_id,banner_id=excluded.banner_id,effect=excluded.effect,updated_at=excluded.updated_at`)
        .bind(uid,choice.firstId,choice.bannerId,effect,Date.now()),
      ...finishArtworkStatements(env,uid,null,choice,guard),
      env.DB.prepare('DELETE FROM mutation_guards WHERE id=?').bind(ticket)
    ]);
  } catch (error) {
    if (/unique.*(?:users\.handle|handle)|(?:users\.handle|handle).*unique/i.test(error.message))
      fail(409, 'handle_taken', 'That handle is already taken. Try another.');
    throw error;
  }
  if(!results[0].results.length){await artworkChoices(env,uid,body);fail(409,'profile_changed','Your profile or uploaded image changed. Refresh and try again.');}
  return { user: profileView(await lookupProfile(env,uid)) };
}

export async function listFriends(env, uidOrUser) {
  const uid = actorId(uidOrUser);
  const result = await env.DB.prepare(`SELECT u.*,p.bio,p.avatar_url,p.banner_url,COALESCE(a.effect,p.effect,'none') AS effect,a.avatar_id AS avatar_asset_id,a.banner_id AS banner_asset_id,
      f.status AS friend_status,f.requester_id,f.created_at AS requested_at,f.updated_at AS friendship_updated_at
    FROM friendships f JOIN users u ON u.uid=CASE WHEN f.user_low=? THEN f.user_high ELSE f.user_low END
    LEFT JOIN user_profiles p ON p.uid=u.uid LEFT JOIN profile_artwork a ON a.uid=u.uid
    WHERE (f.user_low=? OR f.user_high=?) AND u.disabled=0
    ORDER BY u.display_name COLLATE NOCASE,u.handle COLLATE NOCASE,u.uid LIMIT ?`)
    .bind(uid, uid, uid, FRIEND_LIMIT + OUTGOING_REQUEST_LIMIT + INCOMING_REQUEST_LIMIT).all();
  const friends = [], incoming = [], outgoing = [];
  for (const row of result.results) {
    const entry = { ...profileView(row), requestedAt: Number(row.requested_at), since: Number(row.friendship_updated_at) };
    if (row.friend_status === 'accepted') friends.push(entry);
    else if (row.requester_id === uid) outgoing.push(entry);
    else incoming.push(entry);
  }
  return { friends, incoming, outgoing };
}

export async function requestFriend(env, user, body) {
  const uid = actorId(user);
  let other;
  if (body.userId !== undefined) other = await lookupProfile(env, validateId(body.userId));
  else {
    const handle = validateHandle(body.handle);
    other = await env.DB.prepare(`${PROFILE_SELECT} WHERE u.handle=? COLLATE NOCASE AND u.disabled=0`).bind(handle).first();
    if (!other) fail(404, 'profile_not_found', 'No account has that handle. Ask your friend for their exact handle.');
  }
  if (other.uid === uid) fail(400, 'self_friend_request', 'Choose another person to add as a friend.');
  await requireContactAllowed(env, uid, other.uid);
  const existing = await relationshipRow(env, uid, other.uid);
  if (existing) return { profile: profileView(other), relationship: stateOf(existing, uid, other.uid) };
  const [low, high] = pair(uid, other.uid), now = Date.now();
  // All caps and pair uniqueness are checked in the atomic insert. Two
  // simultaneous opposite requests remain a single pending request, never an
  // automatic acceptance without the receiving person's explicit action.
  const inserted = await env.DB.prepare(`INSERT INTO friendships(user_low,user_high,requester_id,status,created_at,updated_at)
    SELECT ?,?,?,'pending',?,?
    WHERE NOT EXISTS(SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?))
      AND (SELECT COUNT(*) FROM friendships WHERE requester_id=? AND status='pending') < ?
      AND (SELECT COUNT(*) FROM friendships WHERE status='pending' AND requester_id!=? AND (user_low=? OR user_high=?)) < ?
      AND (SELECT COUNT(*) FROM friendships WHERE status='accepted' AND (user_low=? OR user_high=?)) < ?
      AND (SELECT COUNT(*) FROM friendships WHERE status='accepted' AND (user_low=? OR user_high=?)) < ?
    ON CONFLICT(user_low,user_high) DO NOTHING RETURNING status,requester_id`)
    .bind(low, high, uid, now, now, uid, other.uid, other.uid, uid, uid, OUTGOING_REQUEST_LIMIT,
      other.uid, other.uid, other.uid, INCOMING_REQUEST_LIMIT,
      uid, uid, FRIEND_LIMIT, other.uid, other.uid, FRIEND_LIMIT).first();
  const row = inserted || await relationshipRow(env, uid, other.uid);
  if (!row) fail(409, 'friend_limit', 'Friend limits reached: up to 100 friends, 30 outgoing requests, and 50 incoming requests per account.');
  return { profile: profileView(other), relationship: stateOf(row, uid, other.uid) };
}

export async function respondFriend(env, user, targetUid, action) {
  const uid = actorId(user), targetId = validateId(targetUid);
  if (uid === targetId) fail(400, 'self_friend_request', 'Choose another person.');
  if (!['accept', 'decline', 'cancel', 'remove'].includes(action))
    fail(400, 'invalid_friend_action', 'Choose accept, decline, cancel, or remove.');
  if (action === 'accept') await requireContactAllowed(env, uid, targetId);
  const [low, high] = pair(uid, targetId);
  const previous = await relationshipRow(env, uid, targetId);
  if (!previous) {
    if (action !== 'accept') return { ok: true, relationship: 'none' };
    fail(404, 'friend_request_not_found', 'This friend request no longer exists.');
  }
  const before = stateOf(previous, uid, targetId);
  if (action === 'accept' && before === 'friends') return { ok: true, relationship: 'friends' };
  const allowed = action === 'accept' || action === 'decline' ? before === 'incoming' : action === 'cancel' ? before === 'outgoing' : before === 'friends';
  if (!allowed) fail(403, 'friend_action_forbidden', 'That action is not available for this friend relationship.');
  if (action === 'accept') {
    const updated = await env.DB.prepare(`UPDATE friendships SET status='accepted',updated_at=?
      WHERE user_low=? AND user_high=? AND status='pending' AND requester_id=?
      AND NOT EXISTS(SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?))
      AND (SELECT COUNT(*) FROM friendships WHERE status='accepted' AND (user_low=? OR user_high=?)) < ?
      AND (SELECT COUNT(*) FROM friendships WHERE status='accepted' AND (user_low=? OR user_high=?)) < ?
      RETURNING status,requester_id`)
      .bind(Date.now(), low, high, targetId, uid, targetId, targetId, uid, uid, uid, FRIEND_LIMIT, targetId, targetId, FRIEND_LIMIT).first();
    if (!updated) {
      const current = await relationshipRow(env, uid, targetId);
      if (current?.status === 'accepted') return { ok: true, relationship: 'friends' };
      if (!current) fail(404, 'friend_request_not_found', 'This friend request was cancelled.');
      fail(409, 'friend_limit', 'An account already has 100 friends. Remove a friend before accepting another.');
    }
    return { ok: true, relationship: 'friends' };
  }
  const status = action === 'remove' ? 'accepted' : 'pending';
  const requester = action === 'cancel' ? uid : targetId;
  // Re-check state/direction in SQL as well as above; a concurrent acceptance
  // cannot be deleted by an earlier stale "decline" or "cancel" action.
  const deletion = action === 'remove'
    ? env.DB.prepare('DELETE FROM friendships WHERE user_low=? AND user_high=? AND status=? RETURNING status').bind(low, high, status)
    : env.DB.prepare('DELETE FROM friendships WHERE user_low=? AND user_high=? AND status=? AND requester_id=? RETURNING status').bind(low, high, status, requester);
  const deleted = await deletion.first();
  if (!deleted) {
    const current = await relationshipRow(env, uid, targetId);
    if (current) fail(409, 'friend_relationship_changed', 'This friend relationship changed. Refresh your friends list.');
  }
  return { ok: true, relationship: 'none' };
}

export async function removeFriend(env, user, targetUid) {
  return respondFriend(env, user, targetUid, 'remove');
}
