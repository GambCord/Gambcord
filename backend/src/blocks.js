import { fail, validateId } from './common.js';
import { enrichProfiles } from './social.js';

export const BLOCK_LIMIT = 100;
export async function isBlockedPair(env, first, second) {
  if (first === second) return false;
  return Boolean(await env.DB.prepare(`SELECT 1 AS blocked FROM user_blocks
    WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?) LIMIT 1`).bind(first, second, second, first).first());
}
export async function requireContactAllowed(env, first, second) {
  if (await isBlockedPair(env, first, second)) fail(403, 'contact_unavailable', 'This person is not available for private contact.');
}
export async function listBlockedIds(env, uid) {
  return (await env.DB.prepare('SELECT blocked_id FROM user_blocks WHERE blocker_id=? ORDER BY created_at,blocked_id').bind(uid).all()).results.map(row => row.blocked_id);
}
export async function privacyState(env, uid, directChannelId = null) {
  const result = await env.DB.batch([
    env.DB.prepare('SELECT revision FROM user_privacy WHERE uid=?').bind(uid),
    env.DB.prepare('SELECT blocked_id FROM user_blocks WHERE blocker_id=?').bind(uid),
    ...(directChannelId ? [env.DB.prepare(`SELECT 1 AS blocked FROM dm_members d JOIN user_blocks b ON
      (b.blocker_id=? AND b.blocked_id=d.user_id) OR (b.blocked_id=? AND b.blocker_id=d.user_id)
      WHERE d.channel_id=? AND d.user_id!=? LIMIT 1`).bind(uid, uid, directChannelId, uid)] : [])
  ]);
  return { privacyRevision: Number(result[0].results[0]?.revision || 0), blockedIds: new Set(result[1].results.map(row => row.blocked_id)), contactBlocked: Boolean(result[2]?.results.length) };
}
export function redactBlockedMessages(messages, blockedIds) {
  return messages.map(message => blockedIds.has(message.author?.id)
    ? { ...message, body: '', media: null, reactions: [], blocked: true }
    : message);
}
export async function listBlocks(env, uid) {
  const result = await env.DB.batch([
    env.DB.prepare('SELECT u.* FROM user_blocks b JOIN users u ON u.uid=b.blocked_id WHERE b.blocker_id=? ORDER BY b.created_at DESC,u.uid LIMIT 100').bind(uid),
    env.DB.prepare('SELECT revision FROM user_privacy WHERE uid=?').bind(uid)
  ]);
  return { blocked: await enrichProfiles(env, result[0].results), privacyRevision: Number(result[1].results[0]?.revision || 0) };
}
export async function blockUser(env, user, body) {
  const uid = user.uid, target = validateId(body.userId);
  if (uid === target) fail(400, 'cannot_block_self', 'Choose another person to block.');
  const person = await env.DB.prepare('SELECT uid FROM users WHERE uid=? AND disabled=0').bind(target).first();
  if (!person) fail(404, 'profile_not_found', 'This profile is not available.');
  const result = await env.DB.batch([
    env.DB.prepare(`INSERT INTO user_blocks(blocker_id,blocked_id,created_at) SELECT ?,?,?
      WHERE (SELECT COUNT(*) FROM user_blocks WHERE blocker_id=?) < ?
      ON CONFLICT(blocker_id,blocked_id) DO NOTHING RETURNING blocked_id`).bind(uid, target, Date.now(), uid, BLOCK_LIMIT),
    env.DB.prepare(`DELETE FROM friendships WHERE user_low=MIN(?,?) AND user_high=MAX(?,?)
      AND EXISTS(SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=?)`).bind(uid, target, uid, target, uid, target)
  ]);
  if (!result[0].results.length && !await env.DB.prepare('SELECT 1 AS ok FROM user_blocks WHERE blocker_id=? AND blocked_id=?').bind(uid, target).first())
    fail(409, 'block_limit', 'You can block up to 100 accounts. Unblock someone before adding another.');
  return listBlocks(env, uid);
}
export async function unblockUser(env, user, targetId) {
  validateId(targetId);
  await env.DB.prepare('DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?').bind(user.uid, targetId).run();
  return listBlocks(env, user.uid);
}
