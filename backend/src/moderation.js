import { fail, textField, validateId } from './common.js';
import { enrichProfiles } from './social.js';
import { serverContext, requirePermission, requireNotTimedOut, memberState, requireLowerMember, serverMutation } from './permissions.js';

export async function moderateMember(env, user, serverId, targetId, body) {
  const context = await serverContext(env, user.uid, serverId);
  requireNotTimedOut(context);
  const permission = { kick: 'kickMembers', ban: 'banMembers', timeout: 'timeoutMembers', untimeout: 'timeoutMembers' }[body.action];
  if (!permission) fail(400, 'invalid_moderation_action', 'Choose kick, ban, timeout, or untimeout.');
  requirePermission(context, permission);
  const member = await memberState(env, context, targetId);
  requireLowerMember(context, member);
  const reason = textField(body.reason ?? '', 'Reason', 0, 300), now = Date.now();
  if (body.action === 'timeout' && (!Number.isSafeInteger(body.durationMinutes) || body.durationMinutes < 1 || body.durationMinutes > 28 * 24 * 60))
    fail(400, 'invalid_timeout', 'Timeouts must last 1–40,320 whole minutes (at most 28 days).');
  const results = await serverMutation(env, context, guard => {
    if (body.action === 'kick') return [
      // Composite foreign keys remove assigned roles and timeout state too.
      env.DB.prepare(`DELETE FROM memberships WHERE server_id=? AND user_id=? AND ${guard}`).bind(serverId, targetId)
    ];
    if (body.action === 'ban') return [
      env.DB.prepare(`INSERT INTO server_bans(server_id,user_id,by_id,reason,created_at)
        SELECT ?,?,?,?,? WHERE ${guard} AND ((SELECT COUNT(*) FROM server_bans WHERE server_id=?)<100
          OR EXISTS(SELECT 1 FROM server_bans WHERE server_id=? AND user_id=?))
        ON CONFLICT(server_id,user_id) DO UPDATE SET by_id=excluded.by_id,reason=excluded.reason,created_at=excluded.created_at RETURNING user_id`)
        .bind(serverId, targetId, user.uid, reason, now, serverId, serverId, targetId),
      env.DB.prepare(`DELETE FROM memberships WHERE server_id=? AND user_id=? AND changes()=1 AND ${guard}`).bind(serverId, targetId)
    ];
    if (body.action === 'untimeout') return [env.DB.prepare(`DELETE FROM server_timeouts WHERE server_id=? AND user_id=? AND ${guard}`).bind(serverId, targetId)];
    return [env.DB.prepare(`INSERT INTO server_timeouts(server_id,user_id,by_id,reason,until_at,created_at)
      SELECT ?,?,?,?,?,? WHERE ${guard}
      ON CONFLICT(server_id,user_id) DO UPDATE SET by_id=excluded.by_id,reason=excluded.reason,until_at=excluded.until_at,created_at=excluded.created_at`)
      .bind(serverId, targetId, user.uid, reason, now + body.durationMinutes * 60000, now)];
  });
  if (body.action === 'ban' && !results[0].results.length) fail(409, 'ban_limit', 'A server can keep up to 100 bans. Remove an old ban before adding another.');
  return { ok: true };
}

export async function listBans(env, user, serverId) {
  const context = await serverContext(env, user.uid, serverId);
  requirePermission(context, 'banMembers');
  const rows = await env.DB.prepare(`SELECT u.*,b.reason AS ban_reason,b.created_at AS ban_created_at,b.by_id AS ban_by
    FROM server_bans b JOIN users u ON u.uid=b.user_id WHERE b.server_id=? ORDER BY b.created_at DESC,b.user_id LIMIT 100`).bind(serverId).all();
  const profiles = await enrichProfiles(env, rows.results);
  return { bans: profiles.map((person, index) => ({ user: person, reason: rows.results[index].ban_reason, createdAt: Number(rows.results[index].ban_created_at), byId: rows.results[index].ban_by })) };
}
export async function unbanMember(env, user, serverId, targetId) {
  validateId(targetId);
  const context = await serverContext(env, user.uid, serverId);
  requireNotTimedOut(context); requirePermission(context, 'banMembers');
  if (targetId === user.uid || targetId === context.server.owner_id) fail(403, 'owner_protected', 'Choose another person for this action.');
  await serverMutation(env, context, guard => [env.DB.prepare(`DELETE FROM server_bans WHERE server_id=? AND user_id=? AND ${guard}`).bind(serverId, targetId)]);
  return { ok: true };
}
