import { fail, randomId, textField, validateColor, validateId, serverView, channelView } from './common.js';
import { validatePublicImageUrl } from './media.js';
import { enrichProfiles } from './social.js';
import { CHANNEL_PERMISSION_KEYS, permissionsToBits, roleView, serverContext, recheckServerRead, channelAccess, channelPermissions, requirePermission, requireNotTimedOut, serverMutation, visibleChannels, memberState, requireLowerMember } from './permissions.js';
import { artworkChoices, finishArtworkStatements } from './artwork.js';

export function serverWithContext(context) {
  return { ...serverView(context.server), myPermissions: context.permissions };
}

export async function getServer(env, user, id) {
  const context = await serverContext(env, user.uid, id);
  const result = await env.DB.batch([
    env.DB.prepare(`SELECT u.*,COALESCE(t.until_at,0) AS timeout_until,EXISTS(SELECT 1 FROM server_voice_mutes v WHERE v.server_id=m.server_id AND v.user_id=u.uid) AS voice_muted FROM users u JOIN memberships m ON m.user_id=u.uid
      LEFT JOIN server_timeouts t ON t.server_id=m.server_id AND t.user_id=u.uid
      WHERE m.server_id=? ORDER BY u.display_name,u.uid LIMIT 100`).bind(id),
    env.DB.prepare('SELECT mr.user_id,mr.role_id,r.position FROM member_roles mr JOIN server_roles r ON r.id=mr.role_id WHERE mr.server_id=?').bind(id)
  ]);
  const profiles = await enrichProfiles(env, result[0].results);
  const now = Date.now();
  const members = profiles.map((person, index) => {
    const roles = result[1].results.filter(role => role.user_id === person.id);
    return { ...person, roleIds: roles.map(role => role.role_id),
      highestRolePosition: person.id === context.server.owner_id ? 1000 : roles.reduce((position, role) => Math.max(position, Number(role.position)), 0),
      voiceMuted: Boolean(result[0].results[index].voice_muted),
      timeoutUntil: Number(result[0].results[index].timeout_until) > now ? Number(result[0].results[index].timeout_until) : null };
  });
  const current = await recheckServerRead(env, context);
  return { server: serverWithContext(current), channels: await visibleChannels(env, current), members, roles: current.roles.map(roleView), myPermissions: current.permissions };
}

export async function updateServer(env, user, id, body) {
  const context = await serverContext(env, user.uid, id);
  requireNotTimedOut(context); requirePermission(context, 'manageServer');
  const previous = context.server;
  const name = textField(body.name ?? previous.name, 'Server name', 1, 48);
  const icon = textField(body.icon ?? previous.icon, 'Server icon', 1, 8);
  const color = validateColor(body.color ?? previous.color);
  const choice=await artworkChoices(env,user.uid,body,id);
  const bannerUrl = choice.bannerId || body.bannerAssetId === null ? '' : validatePublicImageUrl(body.bannerUrl === undefined ? previous.banner_url : body.bannerUrl, { name: 'Server banner' });
  const ticket=randomId(),artGuard=`EXISTS(SELECT 1 FROM mutation_guards WHERE id='${ticket}')`;
  const results=await serverMutation(env, context, guard => [
    env.DB.prepare(`INSERT INTO mutation_guards(id,server_id) SELECT ?,NULL WHERE ${guard} AND ${choice.condition} RETURNING id`).bind(ticket,...choice.values),
    env.DB.prepare(`UPDATE servers SET name=?,icon=?,color=? WHERE id=? AND ${artGuard}`).bind(name, icon, color, id),
    env.DB.prepare(`UPDATE server_settings SET banner_url=? WHERE server_id=? AND ${artGuard}`).bind(bannerUrl, id),
    env.DB.prepare(`INSERT INTO server_artwork(server_id,icon_id,banner_id,updated_at) SELECT ?,?,?,? WHERE ${artGuard}
      ON CONFLICT(server_id) DO UPDATE SET icon_id=excluded.icon_id,banner_id=excluded.banner_id,updated_at=excluded.updated_at`).bind(id,choice.firstId,choice.bannerId,Date.now()),
    ...finishArtworkStatements(env,user.uid,id,choice,artGuard),
    env.DB.prepare('DELETE FROM mutation_guards WHERE id=?').bind(ticket)
  ]);
  if(!results[0].results.length){await artworkChoices(env,user.uid,body,id);fail(409,'artwork_changed','The server artwork changed. Refresh and try again.');}
  return { server: serverWithContext(await serverContext(env, user.uid, id)) };
}

function rolePosition(value, everyone = false) {
  if (!Number.isSafeInteger(value) || value < (everyone ? 0 : 1) || value > 99 || (everyone && value !== 0))
    fail(400, 'invalid_role_position', everyone ? 'The everyone role must keep position 0.' : 'Role positions must be whole numbers from 1 to 99.');
  return value;
}
function requireManageableRole(context, role) {
  if (!context.isOwner && Number(role.position) >= context.highestRolePosition)
    fail(403, 'role_hierarchy', 'You can only manage roles below your highest role.');
}
function requireGrantable(context, position, bits) {
  if (!context.isOwner && position >= context.highestRolePosition) fail(403, 'role_hierarchy', 'New or edited roles must remain below your highest role.');
  if (!context.isOwner && (bits & ~context.rawBits)) fail(403, 'permission_escalation', 'You can only grant permissions you already have.');
}
async function roleContext(env, user, serverId, roleId = null) {
  const context = await serverContext(env, user.uid, serverId);
  requireNotTimedOut(context); requirePermission(context, 'manageRoles');
  if (roleId === null) return { context };
  validateId(roleId);
  const role = context.roles.find(item => item.id === roleId);
  if (!role) fail(404, 'role_not_found', 'This role does not exist in this server.');
  requireManageableRole(context, role);
  return { context, role };
}
export async function createRole(env, user, serverId, body) {
  const { context } = await roleContext(env, user, serverId);
  const name = textField(body.name, 'Role name', 1, 32), color = validateColor(body.color || '#a7a4f5');
  const position = rolePosition(body.position), bits = permissionsToBits(body.permissions ?? {});
  requireGrantable(context, position, bits);
  const id = randomId();
  const result = await serverMutation(env, context, guard => [
    env.DB.prepare(`INSERT INTO server_roles(id,server_id,name,color,position,permissions,is_everyone)
      SELECT ?,?,?,?,?,?,0 WHERE ${guard} AND (SELECT COUNT(*) FROM server_roles WHERE server_id=?)<20 RETURNING *`)
      .bind(id, serverId, name, color, position, bits, serverId)
  ]);
  if (!result[0].results.length) fail(409, 'role_limit', 'A server can have up to 20 roles including everyone.');
  return { role: roleView(result[0].results[0]) };
}
export async function updateRole(env, user, serverId, roleId, body) {
  const { context, role } = await roleContext(env, user, serverId, roleId);
  const name = textField(body.name ?? role.name, 'Role name', 1, 32);
  if (role.is_everyone && name !== '@everyone') fail(400, 'everyone_protected', 'The everyone role keeps its name.');
  const color = validateColor(body.color ?? role.color), position = rolePosition(body.position ?? Number(role.position), Boolean(role.is_everyone));
  const bits = body.permissions === undefined ? Number(role.permissions) : permissionsToBits(body.permissions);
  requireGrantable(context, position, bits);
  const result = await serverMutation(env, context, guard => [
    env.DB.prepare(`UPDATE server_roles SET name=?,color=?,position=?,permissions=? WHERE id=? AND server_id=? AND ${guard} RETURNING *`)
      .bind(name, color, position, bits, roleId, serverId)
  ]);
  return { role: roleView(result[0].results[0]) };
}
export async function deleteRole(env, user, serverId, roleId) {
  const { context, role } = await roleContext(env, user, serverId, roleId);
  if (role.is_everyone) fail(400, 'everyone_protected', 'The everyone role cannot be deleted.');
  await serverMutation(env, context, guard => [env.DB.prepare(`DELETE FROM server_roles WHERE id=? AND server_id=? AND ${guard}`).bind(roleId, serverId)]);
  return { ok: true };
}
export async function setMemberRoles(env, user, serverId, targetId, body) {
  const { context } = await roleContext(env, user, serverId);
  const member = await memberState(env, context, targetId);
  requireLowerMember(context, member);
  if (!Array.isArray(body.roleIds) || body.roleIds.length > 10 || new Set(body.roleIds).size !== body.roleIds.length)
    fail(400, 'invalid_member_roles', 'Choose at most 10 different roles for a member.');
  const assigned = body.roleIds.map(id => {
    validateId(id);
    const role = context.roles.find(item => item.id === id && !item.is_everyone);
    if (!role) fail(400, 'invalid_member_roles', 'Choose roles in this server; everyone is included automatically.');
    requireManageableRole(context, role); requireGrantable(context, Number(role.position), Number(role.permissions));
    return role;
  });
  await serverMutation(env, context, guard => [
    env.DB.prepare(`DELETE FROM member_roles WHERE server_id=? AND user_id=? AND ${guard}`).bind(serverId, targetId),
    ...assigned.map(role => env.DB.prepare(`INSERT INTO member_roles(server_id,user_id,role_id) SELECT ?,?,? WHERE ${guard}`).bind(serverId, targetId, role.id))
  ]);
  const [person] = await enrichProfiles(env, [member.user]);
  const timeout = await env.DB.prepare('SELECT until_at FROM server_timeouts WHERE server_id=? AND user_id=?').bind(serverId, targetId).first();
  return { member: { ...person, roleIds: assigned.map(role => role.id), highestRolePosition: assigned.reduce((position, role) => Math.max(position, Number(role.position)), 0), timeoutUntil: timeout?.until_at > Date.now() ? Number(timeout.until_at) : null } };
}

const overrideView = row => ({ roleId: row.role_id, allow: CHANNEL_PERMISSION_KEYS.filter((key, index) => Number(row.allow_bits) & (1 << index)), deny: CHANNEL_PERMISSION_KEYS.filter((key, index) => Number(row.deny_bits) & (1 << index)) });
export async function getChannelPermissions(env, user, channelId) {
  const channel = await channelAccess(env, user.uid, channelId);
  if (!channel.context) fail(400, 'dm_permissions', 'Direct conversations do not have server role overrides.');
  requirePermission(channel.context, 'manageChannels');
  const rows = await env.DB.prepare('SELECT * FROM channel_overrides WHERE channel_id=? ORDER BY role_id').bind(channelId).all();
  requirePermission(await recheckServerRead(env, channel.context), 'manageChannels');
  return { overrides: rows.results.map(overrideView) };
}
function overrideBits(keys) {
  if (!Array.isArray(keys) || keys.length > 4 || new Set(keys).size !== keys.length || keys.some(key => !CHANNEL_PERMISSION_KEYS.includes(key)))
    fail(400, 'invalid_channel_override', 'Channel overrides support viewChannel, sendMessages, react, and embedLinks.');
  return keys.reduce((bits, key) => bits | (1 << CHANNEL_PERMISSION_KEYS.indexOf(key)), 0);
}
export async function setChannelPermissions(env, user, channelId, body) {
  const channel = await channelAccess(env, user.uid, channelId), context = channel.context;
  if (!context) fail(400, 'dm_permissions', 'Direct conversations do not have server role overrides.');
  requireNotTimedOut(context); requirePermission(context, 'manageChannels');
  if (!Array.isArray(body.overrides) || body.overrides.length > 20) fail(400, 'invalid_channel_override', 'Provide up to 20 role overrides.');
  const seen = new Set();
  const overrides = body.overrides.map(value => {
    if (!value || typeof value !== 'object') fail(400, 'invalid_channel_override', 'Each override needs a role, allow list, and deny list.');
    const roleId = validateId(value.roleId);
    if (seen.has(roleId) || !context.roles.some(role => role.id === roleId)) fail(400, 'invalid_channel_override', 'Use each role from this server at most once.');
    seen.add(roleId);
    const allow = overrideBits(value.allow ?? []), deny = overrideBits(value.deny ?? []);
    if (allow & deny) fail(400, 'invalid_channel_override', 'A permission cannot be both allowed and denied for the same role.');
    return { role_id: roleId, allow_bits: allow, deny_bits: deny };
  });
  if (!context.isOwner) {
    const previous = (await env.DB.prepare('SELECT * FROM channel_overrides WHERE channel_id=?').bind(channelId).all()).results;
    const touchedIds = new Set([...previous, ...overrides].map(row => row.role_id));
    for (const roleId of touchedIds) {
      const before = previous.find(row => row.role_id === roleId) ?? { allow_bits: 0, deny_bits: 0 };
      const after = overrides.find(row => row.role_id === roleId) ?? { allow_bits: 0, deny_bits: 0 };
      if (before.allow_bits === after.allow_bits && before.deny_bits === after.deny_bits) continue;
      const role = context.roles.find(item => item.id === roleId);
      if (!role) fail(409, 'permissions_changed', 'Server roles changed. Refresh and try again.');
      requireManageableRole(context, role);
      // Removing a deny also grants a capability back. Channel managers cannot
      // use overrides to give themselves or anyone else privileges they lack.
      const grants = (after.allow_bits & ~before.allow_bits) | (before.deny_bits & ~after.deny_bits);
      if (grants & ~context.rawBits) fail(403, 'permission_escalation', 'You can only grant channel permissions you already have.');
    }
  }
  await serverMutation(env, context, guard => [
    env.DB.prepare(`DELETE FROM channel_overrides WHERE channel_id=? AND ${guard}`).bind(channelId),
    ...overrides.map(row => env.DB.prepare(`INSERT INTO channel_overrides(channel_id,role_id,allow_bits,deny_bits) SELECT ?,?,?,? WHERE ${guard}`).bind(channelId, row.role_id, row.allow_bits, row.deny_bits)),
    // Permission changes invalidate client polls even when message text did not
    // change. Hidden channels are denied before Firestore is ever contacted.
    env.DB.prepare(`UPDATE channels SET revision=revision+1 WHERE id=? AND ${guard}`).bind(channelId)
  ]);
  const fresh = await serverContext(env, user.uid, context.server.id);
  return { overrides: overrides.map(overrideView), channel: { ...channelView(channel), permissions: channelPermissions(fresh, channelId) } };
}
