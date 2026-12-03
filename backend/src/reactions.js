import { fail, validateId } from './common.js';
import { enrichProfiles } from './social.js';
import { channelAccess, requireChannelMutation, channelMutation } from './permissions.js';
import { limitSend } from './quota.js';
import { requireContactAllowed } from './blocks.js';
import { EMOJI_VALUES } from '../../web/emoji-data.js';

// A data-only catalog shared with the picker prevents newly displayed choices
// being rejected by the API. No browser code or external emoji API is loaded.
export const REACTION_EMOJIS = EMOJI_VALUES;

// Counts are maintained transactionally by SQLite triggers. Each page reads at
// most 8 aggregate rows and 8 own-reaction rows per message, not every member's
// individual reaction. Personalized `me` is never saved to Firestore.
export async function reactionsForMessages(env, ids, uid) {
  const map = new Map();
  for (let start = 0; start < ids.length; start += 75) {
    const chunk = ids.slice(start, start + 75);
    if (!chunk.length) continue;
    const marks = chunk.map(() => '?').join(',');
    const results = await env.DB.batch([
      env.DB.prepare(`SELECT * FROM message_reaction_counts WHERE message_id IN (${marks}) ORDER BY message_id,emoji`).bind(...chunk),
      env.DB.prepare(`SELECT message_id,emoji FROM message_reactions WHERE user_id=? AND message_id IN (${marks})`).bind(uid, ...chunk)
    ]);
    const own = new Set(results[1].results.map(row => `${row.message_id}\n${row.emoji}`));
    for (const row of results[0].results) {
      if (!map.has(row.message_id)) map.set(row.message_id, []);
      map.get(row.message_id).push({ emoji: row.emoji, count: Number(row.count), me: own.has(`${row.message_id}\n${row.emoji}`) });
    }
  }
  return map;
}
export async function enrichMessages(env, messages, uid) {
  if (!messages.length) return [];
  const ids = messages.map(message => message.id), authorIds = [...new Set(messages.map(message => message.author.id))];
  const result = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM message_media WHERE message_id IN (${ids.map(() => '?').join(',')})`).bind(...ids),
    env.DB.prepare(`SELECT * FROM users WHERE uid IN (${authorIds.map(() => '?').join(',')})`).bind(...authorIds)
  ]);
  const profiles = new Map((await enrichProfiles(env, result[1].results)).map(person => [person.id, person]));
  const media = new Map(result[0].results.map(row => [row.message_id, JSON.parse(row.media_json)]));
  const reactions = await reactionsForMessages(env, ids, uid);
  return messages.map(message => ({ ...message, author: profiles.get(message.author.id) ?? message.author,
    media: message.deleted ? null : media.get(message.id) ?? null,
    reactions: message.deleted ? [] : reactions.get(message.id) ?? [] }));
}

export async function setReaction(env, user, channelId, messageId, body) {
  const channel = await channelAccess(env, user.uid, channelId);
  requireChannelMutation(channel, 'react'); validateId(messageId);
  const emoji = body.emoji === '❤' ? '❤️' : body.emoji;
  if (!REACTION_EMOJIS.includes(emoji) || typeof body.active !== 'boolean') fail(400, 'invalid_reaction', 'Choose a supported reaction emoji and set active to true or false.');
  const message = await env.DB.prepare('SELECT id,deleted,author_id FROM messages WHERE id=? AND channel_id=?').bind(messageId, channelId).first();
  if (!message) fail(404, 'message_not_found', 'This message does not exist.');
  if (message.deleted) fail(409, 'message_deleted', 'This message has already been deleted.');
  await requireContactAllowed(env, user.uid, message.author_id);
  const current = await env.DB.prepare('SELECT 1 AS present FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=?').bind(messageId, user.uid, emoji).first();
  if (Boolean(current) === body.active) {
    const reactions = (await reactionsForMessages(env, [messageId], user.uid)).get(messageId) ?? [];
    await requireContactAllowed(env, user.uid, message.author_id);
    return { reactions, changed: false, channel, authorId: message.author_id };
  }
  await limitSend(env, user.uid);
  const results = await channelMutation(env, channel, user.uid, guard => [
    body.active
      ? env.DB.prepare(`INSERT OR IGNORE INTO message_reactions(message_id,user_id,emoji,created_at)
        SELECT ?,?,?,? WHERE ${guard}
        AND EXISTS(SELECT 1 FROM messages WHERE id=? AND channel_id=? AND deleted=0)
        AND NOT EXISTS(SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?))
        AND (SELECT value FROM app_state WHERE key='reactions')<100000
        AND (EXISTS(SELECT 1 FROM message_reaction_counts WHERE message_id=? AND emoji=?)
          OR (SELECT COUNT(*) FROM message_reaction_counts WHERE message_id=?)<8) RETURNING message_id`)
        .bind(messageId, user.uid, emoji, Date.now(), messageId, channelId, user.uid, message.author_id, message.author_id, user.uid, messageId, emoji, messageId)
      : env.DB.prepare(`DELETE FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=? AND ${guard} RETURNING message_id`).bind(messageId, user.uid, emoji),
    env.DB.prepare(`UPDATE channels SET revision=revision+1 WHERE id=? AND changes()=1 AND ${guard}`).bind(channelId)
  ]);
  if (body.active && !results[0].results.length) {
    await requireContactAllowed(env, user.uid, message.author_id);
    const exists = await env.DB.prepare('SELECT 1 AS present FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=?').bind(messageId, user.uid, emoji).first();
    if (!exists) {
      const currentMessage = await env.DB.prepare('SELECT deleted FROM messages WHERE id=?').bind(messageId).first();
      if (!currentMessage || currentMessage.deleted) fail(409, 'message_deleted', 'This message has already been deleted.');
      fail(409, 'reaction_limit', 'A message can have 8 reaction types. This app also has a 100,000-reaction storage limit.');
    }
  }
  const reactions = (await reactionsForMessages(env, [messageId], user.uid)).get(messageId) ?? [];
  await requireContactAllowed(env, user.uid, message.author_id);
  return { reactions, changed: results[0].results.length > 0, channel, authorId: message.author_id };
}
