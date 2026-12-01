import { fail, randomId, validateId, channelView } from './common.js';
import { CHANNEL_EXTRAS_SELECT, normalizeChannel, isDirectChannel } from './channel-types.js';

export const PERMISSION_KEYS = Object.freeze(['viewChannel', 'sendMessages', 'react', 'embedLinks', 'manageMessages', 'manageChannels', 'manageRoles', 'kickMembers', 'banMembers', 'timeoutMembers', 'manageServer', 'createInvites']);
export const CHANNEL_PERMISSION_KEYS = Object.freeze(PERMISSION_KEYS.slice(0, 4));
export const DEFAULT_BITS = 15;
export const ALL_BITS = (1 << PERMISSION_KEYS.length) - 1;
export const bitsToPermissions = bits => Object.fromEntries(PERMISSION_KEYS.map((key, i) => [key, Boolean(Number(bits) & (1 << i))]));
export function permissionsToBits(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'invalid_permissions', 'Permissions must be an object of permission names and true or false values.');
  let bits = 0;
  for (const [key, enabled] of Object.entries(value)) {
    const index = PERMISSION_KEYS.indexOf(key);
    if (index < 0 || typeof enabled !== 'boolean') fail(400, 'invalid_permissions', 'Use supported permission names with true or false values.');
    if (enabled) bits |= 1 << index;
  }
  return bits;
}
export function roleView(row) {
  return { id: row.id, serverId: row.server_id, name: row.name, color: row.color, position: Number(row.position), permissions: bitsToPermissions(row.permissions), isEveryone: Boolean(row.is_everyone) };
}
export function requirePermission(context, key) {
  if (!context.permissions[key]) fail(403, 'permission_denied', `You do not have the ${key} permission here.`);
}
export function requireNotTimedOut(context) {
  if (context.timeoutUntil > Date.now()) fail(403, 'member_timed_out', 'You are timed out in this server. You can read channels until the timeout ends.', Math.max(1, Math.ceil((context.timeoutUntil - Date.now()) / 1000)));
}

// Server role state, membership, bans, timeouts and applicable channel overrides
// are read in ONE batch. This immutable context represents one D1 transaction.
function contextFromRows(uid, server, roles, assignments, overrides) {
  const roleIds = new Set(assignments.map(row => row.role_id));
  const everyone = roles.find(role => role.is_everyone);
  const assigned = roles.filter(role => roleIds.has(role.id));
  const isOwner = server.owner_id === uid;
  const rawBits = isOwner ? ALL_BITS : assigned.reduce((bits, role) => bits | Number(role.permissions), everyone ? Number(everyone.permissions) : DEFAULT_BITS);
  const timeoutUntil = !isOwner && Number(server.timeout_until) > Date.now() ? Number(server.timeout_until) : null;
  const context = { server, uid, roles, roleIds, everyone, assigned, isOwner, rawBits, timeoutUntil,
    highestRolePosition: isOwner ? 1000 : assigned.reduce((position, role) => Math.max(position, Number(role.position)), 0),
    overrides, authRevision: Number(server.auth_revision) };
  context.permissions = bitsToPermissions(timeoutUntil ? rawBits & 1 : rawBits);
  return context;
}
export async function serverContext(env, uid, id) {
  validateId(id);
  const result = await env.DB.batch([
    env.DB.prepare(`SELECT s.*,a.icon_id AS icon_asset_id,a.banner_id AS banner_asset_id,COALESCE(x.banner_url,'') AS banner_url,COALESCE(x.auth_revision,0) AS auth_revision,
      EXISTS(SELECT 1 FROM memberships WHERE server_id=s.id AND user_id=?) AS has_access,
      EXISTS(SELECT 1 FROM server_bans WHERE server_id=s.id AND user_id=?) AS is_banned,
      COALESCE((SELECT until_at FROM server_timeouts WHERE server_id=s.id AND user_id=?),0) AS timeout_until,
      (SELECT COUNT(*) FROM memberships WHERE server_id=s.id) AS member_count
      FROM servers s LEFT JOIN server_settings x ON x.server_id=s.id LEFT JOIN server_artwork a ON a.server_id=s.id WHERE s.id=?`).bind(uid, uid, uid, id),
    env.DB.prepare('SELECT * FROM server_roles WHERE server_id=? ORDER BY position DESC,id').bind(id),
    env.DB.prepare('SELECT role_id FROM member_roles WHERE server_id=? AND user_id=?').bind(id, uid),
    env.DB.prepare(`SELECT * FROM channel_overrides WHERE role_id IN (
      SELECT role_id FROM member_roles WHERE server_id=? AND user_id=?
      UNION SELECT id FROM server_roles WHERE server_id=? AND is_everyone=1)`).bind(id, uid, id)
  ]);
  const server = result[0].results[0];
  if (!server) fail(404, 'server_not_found', 'This server does not exist.');
  if (server.is_banned) fail(403, 'server_banned', 'You are banned from this server.');
  if (!server.has_access) fail(403, 'not_a_member', 'You do not have access to this server.');
  return contextFromRows(uid, server, result[1].results, result[2].results, result[3].results);
}

// Bootstrap reads all joined servers in five bounded queries, avoiding an
// N-per-server query loop that could exceed D1's free-plan per-request ceiling.
export async function joinedServerContexts(env, uid) {
  const result = await env.DB.batch([
    env.DB.prepare(`SELECT s.*,a.icon_id AS icon_asset_id,a.banner_id AS banner_asset_id,COALESCE(x.banner_url,'') AS banner_url,COALESCE(x.auth_revision,0) AS auth_revision,
      COALESCE((SELECT until_at FROM server_timeouts WHERE server_id=s.id AND user_id=?),0) AS timeout_until,
      (SELECT COUNT(*) FROM memberships WHERE server_id=s.id) AS member_count
      FROM servers s JOIN memberships m ON m.server_id=s.id AND m.user_id=?
      LEFT JOIN server_settings x ON x.server_id=s.id
      LEFT JOIN server_artwork a ON a.server_id=s.id
      WHERE NOT EXISTS(SELECT 1 FROM server_bans b WHERE b.server_id=s.id AND b.user_id=?) ORDER BY s.created_at,s.id`).bind(uid, uid, uid),
    env.DB.prepare('SELECT r.* FROM server_roles r JOIN memberships m ON m.server_id=r.server_id WHERE m.user_id=? ORDER BY r.position DESC,r.id').bind(uid),
    env.DB.prepare('SELECT * FROM member_roles WHERE user_id=?').bind(uid),
    env.DB.prepare(`SELECT * FROM channel_overrides WHERE role_id IN (
      SELECT role_id FROM member_roles WHERE user_id=?
      UNION SELECT r.id FROM server_roles r JOIN memberships x ON x.server_id=r.server_id WHERE r.is_everyone=1 AND x.user_id=?)`).bind(uid, uid),
    env.DB.prepare(`SELECT c.*,${CHANNEL_EXTRAS_SELECT} FROM channels c JOIN memberships m ON m.server_id=c.server_id LEFT JOIN channel_extras x ON x.channel_id=c.id WHERE m.user_id=? ORDER BY c.created_at,c.id`).bind(uid)
  ]);
  const roleServers = new Map(result[1].results.map(role => [role.id, role.server_id]));
  return result[0].results.map(server => ({
    context: contextFromRows(uid, server, result[1].results.filter(row => row.server_id === server.id),
      result[2].results.filter(row => row.server_id === server.id), result[3].results.filter(row => roleServers.get(row.role_id) === server.id)),
    channels: result[4].results.filter(row => row.server_id === server.id)
  }));
}
export async function recheckServerRead(env, context) {
  const row = await env.DB.prepare('SELECT auth_revision FROM server_settings WHERE server_id=?').bind(context.server.id).first();
  return !row || Number(row.auth_revision) !== context.authRevision ? serverContext(env, context.uid, context.server.id) : context;
}

export function channelPermissions(context, channelId) {
  if (context.isOwner) return bitsToPermissions(ALL_BITS);
  let bits = context.rawBits;
  const overrides = context.overrides.filter(row => row.channel_id === channelId);
  const everyone = overrides.find(row => row.role_id === context.everyone?.id);
  if (everyone) bits = (bits & ~Number(everyone.deny_bits)) | Number(everyone.allow_bits);
  const assigned = overrides.filter(row => context.roleIds.has(row.role_id));
  const denied = assigned.reduce((value, row) => value | Number(row.deny_bits), 0);
  const allowed = assigned.reduce((value, row) => value | Number(row.allow_bits), 0);
  bits = (bits & ~denied) | allowed;
  if (!(bits & 1)) return bitsToPermissions(0);
  return bitsToPermissions(context.timeoutUntil ? bits & 1 : bits);
}

export async function channelAccess(env, uid, id) {
  validateId(id);
  const row = await env.DB.prepare(`SELECT c.*,${CHANNEL_EXTRAS_SELECT},
    EXISTS(SELECT 1 FROM dm_members d WHERE d.channel_id=c.id AND d.user_id=?) AS dm_access,
    EXISTS(SELECT 1 FROM dm_members d JOIN user_blocks b ON
      (b.blocker_id=? AND b.blocked_id=d.user_id) OR (b.blocked_id=? AND b.blocker_id=d.user_id)
      WHERE d.channel_id=c.id AND d.user_id!=?) AS dm_blocked
    FROM channels c LEFT JOIN channel_extras x ON x.channel_id=c.id WHERE c.id=?`).bind(uid, uid, uid, uid, id).first();
  const channel = normalizeChannel(row);
  if (!channel) fail(404, 'channel_not_found', 'This channel does not exist.');
  if (isDirectChannel(channel)) {
    if (!channel.dm_access) fail(403, 'not_a_member', 'You do not have access to this conversation.');
    if (channel.kind === 'dm' && channel.dm_blocked) fail(403, 'contact_unavailable', 'This private conversation is unavailable while a block applies.');
    return { ...channel, owner_id: channel.group_owner_id || null, context: null, permissions: bitsToPermissions(DEFAULT_BITS) };
  }
  const context = await serverContext(env, uid, channel.server_id);
  const permissions = channelPermissions(context, channel.id);
  if (!permissions.viewChannel) fail(403, 'channel_private', 'You do not have permission to view this channel.');
  return { ...channel, owner_id: context.server.owner_id, context, permissions };
}
export async function recheckChannelRead(env, uid, channel) {
  if (!channel.context) return channelAccess(env, uid, channel.id);
  const current = await env.DB.prepare('SELECT auth_revision FROM server_settings WHERE server_id=?').bind(channel.server_id).first();
  if (!current || Number(current.auth_revision) !== channel.context.authRevision) return channelAccess(env, uid, channel.id);
  return channel;
}
export function requireTextChannel(channel) {
  if (channel.kind === 'voice') fail(400, 'voice_channel_only', 'This is a voice channel. Use a text channel for messages and attachments.');
}
export function requireChannelMutation(channel, permission) {
  if (channel.context) requireNotTimedOut(channel.context);
  requireTextChannel(channel);
  if (permission && !channel.permissions[permission]) fail(403, 'permission_denied', `You do not have the ${permission} permission here.`);
}
export async function visibleChannels(env, context) {
  const rows = (await env.DB.prepare(`SELECT c.*,${CHANNEL_EXTRAS_SELECT} FROM channels c LEFT JOIN channel_extras x ON x.channel_id=c.id WHERE c.server_id=? ORDER BY c.created_at,c.id`).bind(context.server.id).all()).results;
  return rows.map(row => ({ ...channelView(row), permissions: channelPermissions(context, row.id) })).filter(row => row.permissions.viewChannel);
}

// Authorization is checked again INSIDE the transaction that performs a write.
// A concurrent kick, ban, timeout or role/override change increments the server's
// revision and makes this guard fail. Once created, the ticket is only visible
// inside this atomic batch and is deleted before commit.
export async function serverMutation(env, context, buildStatements) {
  requireNotTimedOut(context);
  const ticket = randomId();
  const guard = `EXISTS(SELECT 1 FROM mutation_guards WHERE id='${ticket}')`;
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO mutation_guards(id,server_id)
      SELECT ?,s.id FROM servers s JOIN memberships m ON m.server_id=s.id AND m.user_id=?
      JOIN server_settings x ON x.server_id=s.id
      WHERE s.id=? AND x.auth_revision=?
      AND NOT EXISTS(SELECT 1 FROM server_bans b WHERE b.server_id=s.id AND b.user_id=?)
      AND (s.owner_id=? OR NOT EXISTS(SELECT 1 FROM server_timeouts t WHERE t.server_id=s.id AND t.user_id=? AND t.until_at>?)) RETURNING id`)
      .bind(ticket, context.uid, context.server.id, context.authRevision, context.uid, context.uid, context.uid, Date.now()),
    ...buildStatements(guard),
    env.DB.prepare('DELETE FROM mutation_guards WHERE id=?').bind(ticket)
  ]);
  if (!results[0].results.length) fail(409, 'permissions_changed', 'Your server permissions changed. Refresh and try again.');
  return results.slice(1, -1);
}

// Channel writes use the same revision guard. DM membership is checked in each
// mutation statement because there is no server authorization context for DMs.
export async function channelMutation(env, channel, uid, buildStatements) {
  if (channel.context) return serverMutation(env, channel.context, buildStatements);
  const ticket = randomId();
  const guard = `EXISTS(SELECT 1 FROM mutation_guards WHERE id='${ticket}')`;
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO mutation_guards(id,server_id) SELECT ?,NULL
      WHERE EXISTS(SELECT 1 FROM dm_members WHERE channel_id=? AND user_id=?)
      AND (CASE WHEN ?='group' THEN EXISTS(SELECT 1 FROM channel_extras WHERE channel_id=? AND type='group' AND auth_revision=?)
        ELSE NOT EXISTS(SELECT 1 FROM dm_members d JOIN user_blocks b ON
          (b.blocker_id=? AND b.blocked_id=d.user_id) OR (b.blocked_id=? AND b.blocker_id=d.user_id)
          WHERE d.channel_id=? AND d.user_id!=?) END) RETURNING id`)
      .bind(ticket, channel.id, uid, channel.kind, channel.id, Number(channel.direct_auth_revision || 0), uid, uid, channel.id, uid),
    ...buildStatements(guard),
    env.DB.prepare('DELETE FROM mutation_guards WHERE id=?').bind(ticket)
  ]);
  if (!results[0].results.length) fail(403, 'conversation_changed', 'This conversation or its privacy settings changed. Refresh and try again.');
  return results.slice(1, -1);
}

export async function memberState(env, context, targetId) {
  validateId(targetId);
  const rows = await env.DB.batch([
    env.DB.prepare('SELECT u.* FROM users u JOIN memberships m ON m.user_id=u.uid WHERE m.server_id=? AND u.uid=?').bind(context.server.id, targetId),
    env.DB.prepare('SELECT r.* FROM server_roles r JOIN member_roles mr ON mr.role_id=r.id WHERE mr.server_id=? AND mr.user_id=?').bind(context.server.id, targetId)
  ]);
  if (!rows[0].results.length) fail(404, 'member_not_found', 'That person is no longer a member of this server.');
  return { user: rows[0].results[0], roleIds: rows[1].results.map(role => role.id),
    highestRolePosition: targetId === context.server.owner_id ? 1000 : rows[1].results.reduce((position, role) => Math.max(position, Number(role.position)), 0) };
}
export function requireLowerMember(context, member) {
  if (member.user.uid === context.uid) fail(403, 'cannot_moderate_self', 'Choose another member for this action.');
  if (member.user.uid === context.server.owner_id) fail(403, 'owner_protected', 'The server owner cannot be moderated or assigned roles.');
  if (!context.isOwner && member.highestRolePosition >= context.highestRolePosition) fail(403, 'role_hierarchy', 'You can only manage members whose highest role is below yours.');
}
