import { fail, randomId, textField, validateId, channelView } from './common.js';
import { channelAccess, recheckChannelRead, bitsToPermissions, DEFAULT_BITS } from './permissions.js';
import { enrichProfiles } from './social.js';
import { CHANNEL_EXTRAS_SELECT, normalizeChannel } from './channel-types.js';

export const GROUP_LIMITS = Object.freeze({ members: 10, joined: 20, owned: 5 });
function idsField(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 9) fail(400, 'invalid_group_members', 'Choose between 1 and 9 friends.');
  const ids = value.map(validateId);
  if (new Set(ids).size !== ids.length) fail(400, 'invalid_group_members', 'Choose each friend only once.');
  return ids;
}
function candidates(ids) { return `WITH candidates(user_id) AS (VALUES ${ids.map(() => '(?)').join(',')})`; }
const groupsFor = column => `(SELECT COUNT(*) FROM dm_members gm JOIN channel_extras gx ON gx.channel_id=gm.channel_id AND gx.type='group' AND gx.archived=0 WHERE gm.user_id=${column})`;
function groupView(channel, members) {
  return { id: channel.id, name: channel.name, ownerId: channel.group_owner_id, memberCount: members.length, members,
    createdAt: Number(channel.created_at), revision: Number(channel.direct_auth_revision || 0) };
}
async function memberProfiles(env, channelId) {
  const rows = (await env.DB.prepare(`SELECT u.*,COALESCE(o.joined_at,0) AS group_joined_at FROM dm_members m JOIN users u ON u.uid=m.user_id
    LEFT JOIN group_member_order o ON o.channel_id=m.channel_id AND o.user_id=m.user_id
    WHERE m.channel_id=? ORDER BY group_joined_at,u.uid LIMIT 10`).bind(channelId).all()).results;
  const profiles = await enrichProfiles(env, rows);
  return profiles.map((profile, i) => ({ ...profile, joinedAt: Number(rows[i].group_joined_at) }));
}
export async function getGroup(env, user, channelId) {
  let channel = await channelAccess(env, user.uid, channelId);
  if (channel.kind !== 'group') fail(404, 'group_not_found', 'This group does not exist.');
  const members = await memberProfiles(env, channelId);
  const current = await recheckChannelRead(env, user.uid, channel);
  if (current.direct_auth_revision !== channel.direct_auth_revision) fail(409, 'group_changed', 'Group membership changed. Refresh and try again.');
  channel = current;
  return { group: groupView(channel, members), members, channel: { ...channelView(channel), permissions: channel.permissions } };
}
export async function listGroups(env, uid) {
  const result = await env.DB.batch([
    env.DB.prepare(`SELECT c.*,${CHANNEL_EXTRAS_SELECT} FROM channels c JOIN channel_extras x ON x.channel_id=c.id AND x.type='group' AND x.archived=0
      JOIN dm_members me ON me.channel_id=c.id AND me.user_id=? ORDER BY c.created_at,c.id LIMIT 20`).bind(uid),
    env.DB.prepare(`SELECT m.channel_id,u.*,COALESCE(o.joined_at,0) AS group_joined_at FROM dm_members me
      JOIN channel_extras x ON x.channel_id=me.channel_id AND x.type='group' AND x.archived=0
      JOIN dm_members m ON m.channel_id=me.channel_id JOIN users u ON u.uid=m.user_id
      LEFT JOIN group_member_order o ON o.channel_id=m.channel_id AND o.user_id=m.user_id
      WHERE me.user_id=? ORDER BY m.channel_id,group_joined_at,u.uid LIMIT 200`).bind(uid)
  ]);
  const profiles = await enrichProfiles(env, result[1].results);
  const members = result[1].results.map((row, i) => ({ channelId: row.channel_id, profile: { ...profiles[i], joinedAt: Number(row.group_joined_at) } }));
  const current = new Map((await env.DB.prepare(`SELECT x.channel_id,x.auth_revision FROM channel_extras x JOIN dm_members m ON m.channel_id=x.channel_id
    WHERE m.user_id=? AND x.type='group' AND x.archived=0 LIMIT 20`).bind(uid).all()).results.map(row => [row.channel_id, Number(row.auth_revision)]));
  return result[0].results.filter(row => current.get(row.id) === Number(row.direct_auth_revision)).map(row => {
    const channel = normalizeChannel(row);
    const group = groupView(channel, members.filter(item => item.channelId === row.id).map(item => item.profile));
    return { group, channel: { ...channelView(channel), permissions: bitsToPermissions(DEFAULT_BITS) } };
  });
}
export async function createGroup(env, user, body) {
  const friendIds = idsField(body.friendIds), uid = user.uid;
  if (friendIds.includes(uid)) fail(400, 'invalid_group_members', 'You are already included in the group. Choose other friends.');
  const name = textField(body.name ?? 'New group', 'Group name', 1, 48), id = randomId(), now = Date.now();
  const everyone = [uid, ...friendIds];
  const results = await env.DB.batch([
    env.DB.prepare(`${candidates(everyone)} INSERT INTO channels(id,server_id,kind,name,description,created_at)
      SELECT ?,NULL,'dm',?,'A private group conversation.',?
      WHERE (SELECT COUNT(*) FROM channel_extras WHERE owner_id=? AND type='group' AND archived=0)<5
      AND NOT EXISTS(SELECT 1 FROM candidates t WHERE ${groupsFor('t.user_id')}>=20
        OR NOT EXISTS(SELECT 1 FROM users u WHERE u.uid=t.user_id AND u.disabled=0)
        OR (t.user_id!=? AND NOT EXISTS(SELECT 1 FROM friendships f
          WHERE f.user_low=MIN(?,t.user_id) AND f.user_high=MAX(?,t.user_id) AND f.status='accepted')))
      AND NOT EXISTS(SELECT 1 FROM user_blocks b JOIN candidates a ON a.user_id=b.blocker_id JOIN candidates z ON z.user_id=b.blocked_id)
      RETURNING id`).bind(...everyone, id, name, now, uid, uid, uid, uid),
    env.DB.prepare("INSERT INTO channel_extras(channel_id,type,owner_id,created_at) SELECT ?,'group',?,? WHERE EXISTS(SELECT 1 FROM channels WHERE id=?)").bind(id, uid, now, id),
    ...everyone.flatMap((member, i) => [
      env.DB.prepare('INSERT INTO dm_members(channel_id,user_id) SELECT ?,? WHERE EXISTS(SELECT 1 FROM channel_extras WHERE channel_id=? AND type=\'group\')').bind(id, member, id),
      env.DB.prepare('INSERT INTO group_member_order(channel_id,user_id,joined_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM dm_members WHERE channel_id=? AND user_id=?)').bind(id, member, now + i, id, member)
    ])
  ]);
  if (!results[0].results.length) fail(409, 'group_members_unavailable', 'A selected friend is unavailable, a block applies, or a group limit was reached. You can own 5 groups and join 20.');
  return getGroup(env, user, id);
}
async function ownedGroup(env, user, id) {
  const channel = await channelAccess(env, user.uid, id);
  if (channel.kind !== 'group') fail(404, 'group_not_found', 'This group does not exist.');
  if (channel.group_owner_id !== user.uid) fail(403, 'group_owner_required', 'Only the group owner can change its name or add/remove other members.');
  return channel;
}
function groupGuard(env, channel, uid, ticket, requireOwner = true, transferOwner = false) {
  return env.DB.prepare(`INSERT INTO mutation_guards(id,server_id) SELECT ?,NULL
    FROM channel_extras x WHERE x.channel_id=? AND x.type='group' AND x.archived=0 AND x.auth_revision=?
    AND EXISTS(SELECT 1 FROM dm_members m WHERE m.channel_id=x.channel_id AND m.user_id=?)
    AND (?=0 OR x.owner_id=?)
    ${transferOwner ? `AND (NOT EXISTS(SELECT 1 FROM dm_members WHERE channel_id=x.channel_id AND user_id!=?)
      OR EXISTS(SELECT 1 FROM dm_members m WHERE m.channel_id=x.channel_id AND m.user_id!=?
        AND (SELECT COUNT(*) FROM channel_extras owned WHERE owned.owner_id=m.user_id AND owned.type='group' AND owned.archived=0)<5))` : ''}
    RETURNING id`).bind(ticket, channel.id, channel.direct_auth_revision, uid, requireOwner ? 1 : 0, uid, ...(transferOwner ? [uid, uid] : []));
}
export async function renameGroup(env, user, id, body) {
  const channel = await ownedGroup(env, user, id), name = textField(body.name, 'Group name', 1, 48), ticket = randomId();
  const results = await env.DB.batch([
    groupGuard(env, channel, user.uid, ticket),
    env.DB.prepare('UPDATE channels SET name=? WHERE id=? AND EXISTS(SELECT 1 FROM mutation_guards WHERE id=?)').bind(name, id, ticket),
    env.DB.prepare('DELETE FROM mutation_guards WHERE id=?').bind(ticket)
  ]);
  if (!results[0].results.length) fail(409, 'group_changed', 'Group membership changed. Refresh and try again.');
  return getGroup(env, user, id);
}
export async function addGroupMembers(env, user, id, body) {
  const requested = idsField(body.userIds), channel = await ownedGroup(env, user, id);
  const existing = new Set((await env.DB.prepare('SELECT user_id FROM dm_members WHERE channel_id=?').bind(id).all()).results.map(row => row.user_id));
  const ids = requested.filter(member => !existing.has(member));
  if (!ids.length) return getGroup(env, user, id);
  const ticket = randomId(), guard = `EXISTS(SELECT 1 FROM mutation_guards WHERE id='${ticket}')`, now = Date.now();
  const result = await env.DB.batch([
    env.DB.prepare(`${candidates(ids)} INSERT INTO mutation_guards(id,server_id) SELECT ?,NULL
      FROM channel_extras x WHERE x.channel_id=? AND x.type='group' AND x.archived=0 AND x.auth_revision=? AND x.owner_id=?
      AND EXISTS(SELECT 1 FROM dm_members WHERE channel_id=x.channel_id AND user_id=?)
      AND (SELECT COUNT(*) FROM dm_members WHERE channel_id=x.channel_id)+(SELECT COUNT(*) FROM candidates)<=10
      AND NOT EXISTS(SELECT 1 FROM candidates t WHERE ${groupsFor('t.user_id')}>=20
        OR NOT EXISTS(SELECT 1 FROM users u WHERE u.uid=t.user_id AND u.disabled=0)
        OR NOT EXISTS(SELECT 1 FROM friendships f WHERE f.user_low=MIN(?,t.user_id) AND f.user_high=MAX(?,t.user_id) AND f.status='accepted'))
      AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
        (b.blocker_id IN (SELECT user_id FROM candidates) AND b.blocked_id IN (SELECT user_id FROM dm_members WHERE channel_id=? UNION SELECT user_id FROM candidates))
        OR (b.blocked_id IN (SELECT user_id FROM candidates) AND b.blocker_id IN (SELECT user_id FROM dm_members WHERE channel_id=?)))
      RETURNING id`).bind(...ids, ticket, id, channel.direct_auth_revision, user.uid, user.uid, user.uid, user.uid, id, id),
    ...ids.flatMap((member, i) => [
      env.DB.prepare(`INSERT OR IGNORE INTO dm_members(channel_id,user_id) SELECT ?,? WHERE ${guard}`).bind(id, member),
      env.DB.prepare(`INSERT OR IGNORE INTO group_member_order(channel_id,user_id,joined_at) SELECT ?,?,? WHERE ${guard}`).bind(id, member, now + i)
    ]),
    env.DB.prepare('DELETE FROM mutation_guards WHERE id=?').bind(ticket)
  ]);
  if (!result[0].results.length) fail(409, 'group_members_unavailable', 'Group membership changed, a friend is unavailable, a block applies, or the 10-member/group limit was reached.');
  return getGroup(env, user, id);
}
export async function removeGroupMember(env, user, id, targetId) {
  validateId(targetId);
  const channel = await channelAccess(env, user.uid, id);
  if (channel.kind !== 'group') fail(404, 'group_not_found', 'This group does not exist.');
  const leaving = targetId === user.uid;
  if (!leaving && channel.group_owner_id !== user.uid) fail(403, 'group_owner_required', 'Only the group owner can remove other members.');
  if (!await env.DB.prepare('SELECT 1 AS ok FROM dm_members WHERE channel_id=? AND user_id=?').bind(id, targetId).first()) return { ok: true, left: false, ...(await getGroup(env, user, id)) };
  const transferOwner = leaving && channel.group_owner_id === user.uid;
  if (transferOwner) {
    const capacity = await env.DB.prepare(`SELECT COUNT(*) AS remaining,
      COALESCE(SUM((SELECT COUNT(*) FROM channel_extras x WHERE x.owner_id=m.user_id AND x.type='group' AND x.archived=0)<5),0) AS eligible
      FROM dm_members m WHERE m.channel_id=? AND m.user_id!=?`).bind(id, targetId).first();
    if (Number(capacity.remaining) > 0 && Number(capacity.eligible) === 0)
      fail(409, 'group_owner_limit', 'The remaining members already own 5 groups each. A member needs a free ownership slot before you can leave.');
  }
  const ticket = randomId(), guard = `EXISTS(SELECT 1 FROM mutation_guards WHERE id='${ticket}')`;
  const result = await env.DB.batch([
    groupGuard(env, channel, user.uid, ticket, !leaving, transferOwner),
    env.DB.prepare(`UPDATE channel_extras SET owner_id=(SELECT m.user_id FROM dm_members m
      LEFT JOIN group_member_order o ON o.channel_id=m.channel_id AND o.user_id=m.user_id
      WHERE m.channel_id=? AND m.user_id!=?
      AND (SELECT COUNT(*) FROM channel_extras owned WHERE owned.owner_id=m.user_id AND owned.type='group' AND owned.archived=0)<5
      ORDER BY COALESCE(o.joined_at,0),m.user_id LIMIT 1)
      WHERE channel_id=? AND owner_id=? AND ${guard}
      AND EXISTS(SELECT 1 FROM dm_members WHERE channel_id=? AND user_id!=?)`).bind(id, targetId, id, targetId, id, targetId),
    env.DB.prepare(`DELETE FROM dm_members WHERE channel_id=? AND user_id=? AND ${guard}`).bind(id, targetId),
    // Keep unreachable history instead of cascading potentially thousands of
    // message/file writes in a single free-plan request. Active-group caps are
    // freed; archived history remains part of the global storage safety cap.
    env.DB.prepare(`UPDATE channel_extras SET archived=1 WHERE channel_id=? AND ${guard} AND NOT EXISTS(SELECT 1 FROM dm_members WHERE channel_id=?)`).bind(id, id),
    env.DB.prepare('DELETE FROM mutation_guards WHERE id=?').bind(ticket)
  ]);
  if (!result[0].results.length) fail(409, 'group_changed', 'Group membership changed. Refresh and try again.');
  return leaving ? { ok: true, left: true, group: null } : { ok: true, left: false, ...(await getGroup(env, user, id)) };
}
