import { HttpError, fail, randomId, randomCode, integerSetting, textField, validateId, validateColor, validateHandle, encodeCursor, decodeCursor, channelView, messageView, jsonBody } from './common.js';
import { verifyFirebaseToken } from './auth.js';
import { limitApi, limitSend, backendStatus } from './quota.js';
import { readSnapshot, writeSnapshot } from './firestore.js';
import { validateMedia } from './media.js';
import { enrichProfiles, getPublicProfile, saveSocialProfile, listFriends, requestFriend, respondFriend } from './social.js';
import { serverContext, joinedServerContexts, channelAccess, channelPermissions, recheckChannelRead, requirePermission, requireNotTimedOut, requireTextChannel, requireChannelMutation, serverMutation, channelMutation, visibleChannels, bitsToPermissions, DEFAULT_BITS } from './permissions.js';
import { serverWithContext, getServer, updateServer, createRole, updateRole, deleteRole, setMemberRoles, getChannelPermissions, setChannelPermissions } from './community.js';
import { moderateMember, listBans, unbanMember } from './moderation.js';
import { enrichMessages, setReaction } from './reactions.js';
import { issueVoiceTicket, renewVoiceLease, upgradeVoice, withVoiceInvalidation, invalidateChannelVoice, setServerVoiceMute, invalidateBlockedVoice, invalidateGroupVoice, serverVoicePresence } from './voice.js';
import { getGroup, listGroups, createGroup, renameGroup, addGroupMembers, removeGroupMember } from './groups.js';
import { listBlocks, blockUser, unblockUser, requireContactAllowed, privacyState, redactBlockedMessages } from './blocks.js';
import { handleUploadRoute, validateMessageUpload, UPLOAD_MESSAGE_GUARD, uploadGuardBindings, uploadCommitStatements, uploadDeleteStatements } from './uploads.js';
import { rememberRecoveryEmail, recoverAccount } from './recovery.js';
import { handleArtworkRoute } from './artwork.js';
import { handleQueueRoute, upgradeMinecraftQueue, invalidateQueueBlock } from './queue.js';
import { searchTenor } from './tenor.js';
import { isAppAdmin, requireAppAdmin, statusForViewer } from './admin.js';
export { GambCordVoiceRoom } from './voice.js';
export { GambCordMinecraftQueue } from './queue.js';

const PAGE_SIZE = 30;
const API_VERSION = '5.3.0';

async function ensureUser(env, claims) {
  const user = await env.DB.prepare('SELECT * FROM users WHERE uid=?').bind(claims.sub).first();
  if (!user) fail(409, 'profile_required', 'Choose your username to finish creating your GambCord profile.');
  if (user.disabled) fail(403, 'account_disabled', 'This GambCord account has been disabled.');
  return user;
}

export async function registerUser(env, claims, body) {
  // The Firebase identity selects the account; body.uid/id are never trusted.
  // Validate before any write, and let the UNIQUE index arbitrate concurrent
  // registrations without creating a substitute or randomly generated handle.
  const handle = validateHandle(body.handle);
  const displayName = textField(body.displayName ?? handle, 'Display name', 1, 40);
  const prior = await env.DB.prepare('SELECT * FROM users WHERE uid=?').bind(claims.sub).first();
  if (prior?.disabled) fail(403, 'account_disabled', 'This GambCord account has been disabled.');
  if (prior) return { user: (await enrichProfiles(env, [prior]))[0] };
  await env.DB.prepare('INSERT OR IGNORE INTO users(uid,handle,display_name,color,created_at) VALUES(?,?,?,?,?)')
    .bind(claims.sub, handle, displayName, '#a79aff', Date.now()).run();
  const user = await env.DB.prepare('SELECT * FROM users WHERE uid=?').bind(claims.sub).first();
  if (!user) fail(409, 'handle_taken', 'That username is already taken. Choose another username.');
  if (user.disabled) fail(403, 'account_disabled', 'This GambCord account has been disabled.');
  return { user: (await enrichProfiles(env, [user]))[0] };
}

// Only generic base messages enter shared snapshots. Profiles, media and
// personalized reaction flags are always attached later from canonical D1.
export async function canonicalPage(env, channelId, cursor = null) {
  const query = cursor
    ? env.DB.prepare('SELECT * FROM messages WHERE channel_id=? AND (created_at,id) < (?,?) ORDER BY created_at DESC,id DESC LIMIT ?').bind(channelId, cursor.createdAt, cursor.id, PAGE_SIZE + 1)
    : env.DB.prepare('SELECT * FROM messages WHERE channel_id=? ORDER BY created_at DESC,id DESC LIMIT ?').bind(channelId, PAGE_SIZE + 1);
  const result = await env.DB.batch([env.DB.prepare('SELECT revision FROM channels WHERE id=?').bind(channelId), query]);
  if (!result[0].results.length) fail(404, 'channel_not_found', 'This channel does not exist.');
  const rows = result[1].results.slice(0, PAGE_SIZE);
  const nextCursor = result[1].results.length > PAGE_SIZE && rows.length ? encodeCursor(rows[rows.length - 1]) : null;
  return { revision: Number(result[0].results[0].revision), messages: rows.reverse().map(messageView), nextCursor };
}
async function mirrorCurrent(env, channelId) {
  const page = await canonicalPage(env, channelId);
  const mirrored = await writeSnapshot(env, channelId, page.revision, { messages: page.messages, nextCursor: page.nextCursor });
  return backendStatus(env, mirrored.ok ? {} : { mode: 'backup', reason: mirrored.reason });
}

async function bootstrap(env, user) {
  const joined = await joinedServerContexts(env, user.uid);
  const directRows = await env.DB.prepare(`SELECT c.*,u.uid AS other_uid,u.handle AS other_handle,u.display_name AS other_name,u.color AS other_color,u.created_at AS other_created_at
    FROM channels c JOIN dm_members me ON me.channel_id=c.id AND me.user_id=?
    JOIN dm_members them ON them.channel_id=c.id AND them.user_id != ?
    JOIN users u ON u.uid=them.user_id WHERE c.kind='dm'
    AND NOT EXISTS(SELECT 1 FROM channel_extras x WHERE x.channel_id=c.id)
    AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=them.user_id) OR (b.blocked_id=? AND b.blocker_id=them.user_id))
    ORDER BY c.created_at,c.id LIMIT 50`).bind(user.uid, user.uid, user.uid, user.uid).all();
  const profiles = await enrichProfiles(env, [user, ...directRows.results.map(row => ({ uid: row.other_uid, handle: row.other_handle, display_name: row.other_name, color: row.other_color, created_at: row.other_created_at }))]);
  const groups = await listGroups(env, user.uid), privacy = await listBlocks(env, user.uid);
  const channels = joined.flatMap(({ context, channels }) => channels.map(row => ({ ...channelView(row), permissions: channelPermissions(context, row.id) })).filter(row => row.permissions.viewChannel));
  return {
    user: profiles[0], servers: joined.map(({ context }) => serverWithContext(context)),
    capabilities: { appAdmin: isAppAdmin(env, user) },
    channels: [...channels, ...directRows.results.map(row => ({ ...channelView(row), name: row.other_name, permissions: bitsToPermissions(DEFAULT_BITS) })), ...groups.map(item => item.channel)],
    dms: directRows.results.map((row, index) => ({ id: row.id, other: profiles[index + 1] })), groups: groups.map(item => item.group),
    ...privacy, status: await backendStatus(env)
  };
}
async function createServer(env, user, body) {
  const name = textField(body.name, 'Server name', 1, 48), icon = textField(body.icon || '✦', 'Server icon', 1, 8), color = validateColor(body.color || '#8d7cf5');
  const id = randomId(), channelId = randomId(), now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO servers(id,name,icon,color,owner_id,created_at)
      SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM servers WHERE owner_id=?) < 5
      AND (SELECT COUNT(*) FROM memberships WHERE user_id=?) < 20 RETURNING *`).bind(id, name, icon, color, user.uid, now, user.uid, user.uid),
    env.DB.prepare('INSERT INTO memberships(server_id,user_id,joined_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM servers WHERE id=?)').bind(id, user.uid, now, id),
    env.DB.prepare("INSERT INTO channels(id,server_id,kind,name,description,created_at) SELECT ?,?,'text','general','Your place to hang out.',? WHERE EXISTS(SELECT 1 FROM servers WHERE id=?)").bind(channelId, id, now, id)
  ]);
  if (!results[0].results.length) fail(409, 'server_limit', 'You can own 5 servers and belong to 20 servers.');
  const context = await serverContext(env, user.uid, id);
  return { server: serverWithContext(context), channels: await visibleChannels(env, context) };
}
async function createChannel(env, user, serverId, body) {
  const context = await serverContext(env, user.uid, serverId);
  requireNotTimedOut(context); requirePermission(context, 'manageChannels');
  const name = textField(body.name, 'Channel name', 1, 32).toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) fail(400, 'invalid_channel_name', 'Use lowercase letters, numbers, hyphens, or underscores for channel names.');
  const description = textField(body.description || '', 'Description', 0, 160), id = randomId(), kind = body.kind ?? 'text', now = Date.now();
  if (!['text', 'voice'].includes(kind)) fail(400, 'invalid_channel_kind', 'Choose text or voice for a server channel.');
  const result = await serverMutation(env, context, guard => [
    env.DB.prepare(`INSERT INTO channels(id,server_id,kind,name,description,created_at)
      SELECT ?,?,'text',?,?,? WHERE ${guard} AND (SELECT COUNT(*) FROM channels WHERE server_id=?) < 20
      AND NOT EXISTS(SELECT 1 FROM channels WHERE server_id=? AND name=?) RETURNING *`).bind(id, serverId, name, description, now, serverId, serverId, name),
    ...(kind === 'voice' ? [env.DB.prepare(`INSERT INTO channel_extras(channel_id,type,created_at)
      SELECT ?,'voice',? WHERE ${guard} AND EXISTS(SELECT 1 FROM channels WHERE id=?)`).bind(id, now, id)] : [])
  ]);
  const row = result[0].results[0];
  if (!row) fail(409, 'channel_limit', 'This server already has that channel name or has reached 20 channels.');
  return { channel: { ...channelView({ ...row, channel_type: kind }), permissions: channelPermissions(context, id) } };
}
async function createInvite(env, user, serverId) {
  const context = await serverContext(env, user.uid, serverId);
  requireNotTimedOut(context); requirePermission(context, 'createInvites');
  const current = await env.DB.prepare('SELECT code,expires_at,max_uses FROM invites WHERE server_id=? AND expires_at>? AND uses<max_uses').bind(serverId, Date.now()).first();
  if (current) return { code: current.code, expiresAt: Number(current.expires_at), maxUses: current.max_uses };
  const code = randomCode(), expiresAt = Date.now() + 7 * 86400000;
  await serverMutation(env, context, guard => [env.DB.prepare(`INSERT INTO invites(server_id,code,expires_at,uses,max_uses)
    SELECT ?,?,?,0,50 WHERE ${guard}
    ON CONFLICT(server_id) DO UPDATE SET code=excluded.code,expires_at=excluded.expires_at,uses=0,max_uses=50`).bind(serverId, code, expiresAt)]);
  return { code, expiresAt, maxUses: 50 };
}
async function joinInvite(env, user, body) {
  const code = textField(body.code, 'Invite code', 20, 64), now = Date.now();
  const invite = await env.DB.prepare('SELECT * FROM invites WHERE code=? AND expires_at>? AND uses<max_uses').bind(code, now).first();
  if (!invite) fail(404, 'invalid_invite', 'This invite is invalid, expired, or used up. Ask a server moderator for a new one.');
  if (await env.DB.prepare('SELECT 1 AS banned FROM server_bans WHERE server_id=? AND user_id=?').bind(invite.server_id, user.uid).first()) fail(403, 'server_banned', 'You are banned from this server.');
  const existing = await env.DB.prepare('SELECT 1 AS ok FROM memberships WHERE server_id=? AND user_id=?').bind(invite.server_id, user.uid).first();
  if (!existing) {
    const results = await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO memberships(server_id,user_id,joined_at)
        SELECT server_id,?,? FROM invites WHERE code=? AND expires_at>? AND uses<max_uses
        AND NOT EXISTS(SELECT 1 FROM server_bans b WHERE b.server_id=invites.server_id AND b.user_id=?)
        AND (SELECT COUNT(*) FROM memberships WHERE server_id=invites.server_id)<100
        AND (SELECT COUNT(*) FROM memberships WHERE user_id=?)<20 RETURNING server_id`).bind(user.uid, now, code, now, user.uid, user.uid),
      env.DB.prepare('UPDATE invites SET uses=uses+1 WHERE code=? AND changes()=1').bind(code)
    ]);
    if (!results[0].results.length) {
      const membership = await env.DB.prepare('SELECT 1 AS ok FROM memberships WHERE server_id=? AND user_id=?').bind(invite.server_id, user.uid).first();
      if (!membership) fail(409, 'membership_limit', 'The invite changed, a ban applies, the server reached 100 members, or you reached 20 servers.');
    }
  }
  const context = await serverContext(env, user.uid, invite.server_id);
  requireNotTimedOut(context);
  return { server: serverWithContext(context), channels: await visibleChannels(env, context) };
}
async function directMessage(env, user, body) {
  const handle = validateHandle(body.handle);
  const other = await env.DB.prepare('SELECT * FROM users WHERE handle=? AND disabled=0').bind(handle).first();
  if (!other) fail(404, 'user_not_found', 'That person has not set up a GambCord profile yet. Check their exact handle.');
  if (other.uid === user.uid) fail(400, 'self_dm', 'Choose another person to message.');
  await requireContactAllowed(env, user.uid, other.uid);
  const key = JSON.stringify([user.uid, other.uid].sort());
  let channel = await env.DB.prepare('SELECT * FROM channels WHERE dm_key=?').bind(key).first();
  if (!channel) {
    const id = randomId();
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO channels(id,server_id,kind,name,description,dm_key,created_at)
        SELECT ?,NULL,'dm','Direct message','A private conversation.',?,?
        WHERE (SELECT COUNT(*) FROM dm_members d WHERE d.user_id=? AND NOT EXISTS(SELECT 1 FROM channel_extras x WHERE x.channel_id=d.channel_id))<50
        AND (SELECT COUNT(*) FROM dm_members d WHERE d.user_id=? AND NOT EXISTS(SELECT 1 FROM channel_extras x WHERE x.channel_id=d.channel_id))<50
        AND NOT EXISTS(SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?))`).bind(id, key, Date.now(), user.uid, other.uid, user.uid, other.uid, other.uid, user.uid),
      env.DB.prepare('INSERT OR IGNORE INTO dm_members(channel_id,user_id) SELECT ?,? WHERE EXISTS(SELECT 1 FROM channels WHERE id=?)').bind(id, user.uid, id),
      env.DB.prepare('INSERT OR IGNORE INTO dm_members(channel_id,user_id) SELECT ?,? WHERE EXISTS(SELECT 1 FROM channels WHERE id=?)').bind(id, other.uid, id)
    ]);
    channel = await env.DB.prepare('SELECT * FROM channels WHERE dm_key=?').bind(key).first();
    if (!channel) {
      await requireContactAllowed(env, user.uid, other.uid);
      fail(409, 'dm_limit', 'One of you has reached the limit of 50 direct conversations.');
    }
  }
  channel = await channelAccess(env, user.uid, channel.id);
  return { channel: { ...channelView(channel), name: other.display_name, permissions: bitsToPermissions(DEFAULT_BITS) }, other: (await enrichProfiles(env, [other]))[0] };
}

async function finishPage(env, user, channel, page, status, knownPrivacy = null) {
  let privacy = await privacyState(env, user.uid, channel.kind === 'dm' ? channel.id : null);
  if (privacy.contactBlocked) fail(403, 'contact_unavailable', 'This private conversation is unavailable while a block applies.');
  // A block changes a viewer's page even when no message has changed. Never
  // acknowledge that privacy revision with an empty unchanged response.
  if (page.unchanged && privacy.privacyRevision !== (knownPrivacy ?? 0)) page = { ...(await canonicalPage(env, channel.id)), unchanged: false };
  let messages = await enrichMessages(env, page.messages, user.uid);
  const current = await recheckChannelRead(env, user.uid, channel);
  privacy = await privacyState(env, user.uid, channel.kind === 'dm' ? channel.id : null);
  if (privacy.contactBlocked) fail(403, 'contact_unavailable', 'This private conversation is unavailable while a block applies.');
  if (page.unchanged && privacy.privacyRevision !== (knownPrivacy ?? 0)) {
    page = { ...(await canonicalPage(env, channel.id)), unchanged: false };
    messages = await enrichMessages(env, page.messages, user.uid);
    await recheckChannelRead(env, user.uid, current);
    privacy = await privacyState(env, user.uid, channel.kind === 'dm' ? channel.id : null);
    if (privacy.contactBlocked) fail(403, 'contact_unavailable', 'This private conversation is unavailable while a block applies.');
  }
  return { ...page, messages: redactBlockedMessages(messages, privacy.blockedIds), privacyRevision: privacy.privacyRevision, permissions: current.permissions, status };
}
async function getMessages(env, user, channelId, url) {
  const channel = await channelAccess(env, user.uid, channelId);
  requireTextChannel(channel);
  const before = url.searchParams.get('before'), rawKnown = url.searchParams.get('knownRevision'), rawPrivacy = url.searchParams.get('knownPrivacyRevision');
  const known = rawKnown == null ? null : Number(rawKnown);
  const knownPrivacy = rawPrivacy == null ? null : Number(rawPrivacy);
  if (rawKnown != null && (!/^\d{1,16}$/.test(rawKnown) || !Number.isSafeInteger(known))) fail(400, 'invalid_revision', 'Invalid channel revision.');
  if (rawPrivacy != null && (!/^\d{1,16}$/.test(rawPrivacy) || !Number.isSafeInteger(knownPrivacy))) fail(400, 'invalid_revision', 'Invalid privacy revision.');
  if (!before && known === Number(channel.revision)) return finishPage(env, user, channel, { messages: [], revision: Number(channel.revision), unchanged: true, nextCursor: null }, await backendStatus(env), knownPrivacy);
  let snapshot, reason;
  if (!before) {
    snapshot = await readSnapshot(env, channelId);
    if (snapshot.ok && snapshot.revision === Number(channel.revision)) {
      const current = await env.DB.prepare('SELECT revision FROM channels WHERE id=?').bind(channelId).first();
      if (Number(current?.revision) === snapshot.revision) return finishPage(env, user, channel,
        { messages: snapshot.messages, revision: snapshot.revision, unchanged: false, nextCursor: snapshot.nextCursor },
        await backendStatus(env, { mode: 'firestore', reason: 'Firebase is serving this channel. Every message is also saved in the durable backup.' }));
    }
    reason = snapshot.ok ? 'The Firebase snapshot is catching up. This page is from the durable backup.' : snapshot.reason;
  } else reason = 'Older history is served from the durable backup.';
  // Recheck after the external request before materializing canonical content.
  await recheckChannelRead(env, user.uid, channel);
  const page = await canonicalPage(env, channelId, before ? decodeCursor(before) : null);
  if (!before && snapshot?.ok && snapshot.revision !== page.revision) await writeSnapshot(env, channelId, page.revision, { messages: page.messages, nextCursor: page.nextCursor });
  return finishPage(env, user, channel, { ...page, unchanged: false }, await backendStatus(env, { mode: 'backup', reason }));
}
async function sendMessage(env, user, channelId, body) {
  const channel = await channelAccess(env, user.uid, channelId);
  requireChannelMutation(channel, 'sendMessages');
  const id = validateId(body.id);
  const media = await validateMessageUpload(env, user.uid, channelId, id, validateMedia(body.media));
  if (media && !channel.permissions.embedLinks) fail(403, 'permission_denied', 'You do not have permission to embed media in this channel.');
  const content = textField(body.body ?? '', 'Message', media ? 0 : 1, 2000);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) fail(400, 'invalid_message_id', 'Use a UUID v4 as the message ID.');
  const existing = await env.DB.prepare('SELECT * FROM messages WHERE id=?').bind(id).first();
  if (existing) {
    if (existing.channel_id !== channelId || existing.author_id !== user.uid) fail(409, 'message_id_conflict', 'This message identifier is already used.');
    return { message: (await enrichMessages(env, [messageView(existing)], user.uid))[0], status: await backendStatus(env) };
  }
  await limitSend(env, user.uid);
  const results = await channelMutation(env, channel, user.uid, guard => [
    env.DB.prepare(`INSERT OR IGNORE INTO messages(id,channel_id,author_id,author_handle,author_name,author_color,body,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE ${guard} AND (SELECT value FROM app_state WHERE key='messages') < ? AND ${UPLOAD_MESSAGE_GUARD} RETURNING *`)
      .bind(id, channelId, user.uid, user.handle, user.display_name, user.color, content, Date.now(), integerSetting(env, 'MAX_MESSAGES', 50000, 1, 50000), ...uploadGuardBindings(user.uid, channelId, id, media)),
    env.DB.prepare(`UPDATE channels SET revision=revision+1 WHERE id=? AND changes()=1 AND ${guard}`).bind(channelId),
    env.DB.prepare(`UPDATE app_state SET value=value+1 WHERE key='messages' AND changes()=1 AND ${guard}`),
    ...(media ? [env.DB.prepare(`INSERT INTO message_media(message_id,media_json) SELECT ?,? WHERE changes()=1 AND ${guard}`).bind(id, JSON.stringify(media))] : []),
    ...uploadCommitStatements(env, user.uid, channelId, id, media, guard)
  ]);
  let row = results[0].results[0];
  if (!row) {
    row = await env.DB.prepare('SELECT * FROM messages WHERE id=?').bind(id).first();
    if (!row) {
      await validateMessageUpload(env, user.uid, channelId, id, media);
      fail(507, 'storage_safety_limit', 'The app has reached its 50,000-message storage safety limit. Ask the owner to archive history.');
    }
    if (row.channel_id !== channelId || row.author_id !== user.uid) fail(409, 'message_id_conflict', 'This message identifier is already used.');
  }
  const status = await mirrorCurrent(env, channelId);
  return { message: (await enrichMessages(env, [messageView(row)], user.uid))[0], status };
}
async function changeMessage(env, user, channelId, id, body, deleting) {
  const channel = await channelAccess(env, user.uid, channelId);
  requireChannelMutation(channel, deleting ? null : 'sendMessages'); validateId(id);
  const message = await env.DB.prepare('SELECT * FROM messages WHERE id=? AND channel_id=?').bind(id, channelId).first();
  if (!message) fail(404, 'message_not_found', 'This message does not exist.');
  if (message.author_id !== user.uid && !(deleting && channel.permissions.manageMessages)) fail(403, 'message_owner_required', 'You can only edit your own messages. Members with Manage messages can also remove messages.');
  if (message.deleted) {
    if (deleting) return { ok: true, status: await backendStatus(env) };
    fail(409, 'message_deleted', 'This message has already been deleted.');
  }
  const previousMedia = await env.DB.prepare('SELECT media_json FROM message_media WHERE message_id=?').bind(id).first();
  const media = await validateMessageUpload(env, user.uid, channelId, id, deleting ? null : body.media === undefined ? (previousMedia ? JSON.parse(previousMedia.media_json) : null) : validateMedia(body.media));
  if (!deleting && body.media !== undefined && media && !channel.permissions.embedLinks) fail(403, 'permission_denied', 'You do not have permission to embed media in this channel.');
  const content = deleting ? '' : textField(body.body ?? '', 'Message', media ? 0 : 1, 2000);
  await limitSend(env, user.uid);
  const result = await channelMutation(env, channel, user.uid, guard => [
    env.DB.prepare(`UPDATE messages SET body=?,deleted=?,edited_at=? WHERE id=? AND channel_id=? AND deleted=0 AND ${guard} AND ${UPLOAD_MESSAGE_GUARD} RETURNING *`)
      .bind(content, deleting ? 1 : 0, Date.now(), id, channelId, ...uploadGuardBindings(user.uid, channelId, id, media)),
    env.DB.prepare(`UPDATE channels SET revision=revision+1 WHERE id=? AND changes()=1 AND ${guard}`).bind(channelId),
    ...(deleting || body.media !== undefined ? [media
      ? env.DB.prepare(`INSERT INTO message_media(message_id,media_json) SELECT ?,? WHERE changes()=1 AND ${guard}
          ON CONFLICT(message_id) DO UPDATE SET media_json=excluded.media_json`).bind(id, JSON.stringify(media))
      : env.DB.prepare(`DELETE FROM message_media WHERE message_id=? AND changes()=1 AND ${guard}`).bind(id)] : []),
    ...(deleting || body.media !== undefined ? uploadDeleteStatements(env, id, media?.kind === 'upload' ? media.attachmentId : null, guard) : []),
    ...uploadCommitStatements(env, user.uid, channelId, id, media, guard)
  ]);
  if (!result[0].results.length) {
    await validateMessageUpload(env, user.uid, channelId, id, media);
    fail(409, 'message_changed', 'This message changed. Reload the channel.');
  }
  const status = await mirrorCurrent(env, channelId);
  return deleting ? { ok: true, status } : { message: (await enrichMessages(env, [messageView(result[0].results[0])], user.uid))[0], status };
}
async function reactToMessage(env, user, channelId, messageId, body) {
  const result = await setReaction(env, user, channelId, messageId, body);
  const status = result.changed ? await mirrorCurrent(env, channelId) : await backendStatus(env);
  await recheckChannelRead(env, user.uid, result.channel);
  await requireContactAllowed(env, user.uid, result.authorId);
  return { reactions: result.reactions, status };
}

async function dispatchRoute(request, env, url, user) {
  const path = url.pathname.replace(/\/$/, ''), method = request.method;
  let match;
  const artwork = await handleArtworkRoute(request, env, url, user);
  if (artwork.handled) return artwork.response;
  const queue = await handleQueueRoute(request, env, url, user);
  if (queue.handled) return queue.response;
  const upload = await handleUploadRoute(request, env, url, user);
  if (upload.handled) return upload.response;
  if (method === 'GET' && path === '/v1/gifs/tenor') return searchTenor(url, env, user);
  if (method === 'GET' && path === '/v1/bootstrap') return bootstrap(env, user);
  if (method === 'GET' && path === '/v1/status') { requireAppAdmin(env, user); return { status: await backendStatus(env) }; }
  if (method === 'POST' && path === '/v1/profile') return saveSocialProfile(env, user, await jsonBody(request));
  if (method === 'GET' && (match = /^\/v1\/profiles\/([^/]+)$/.exec(path))) return getPublicProfile(env, match[1], user.uid);
  if (method === 'GET' && path === '/v1/friends') return listFriends(env, user.uid);
  if (method === 'POST' && path === '/v1/friends') return requestFriend(env, user, await jsonBody(request));
  if (method === 'POST' && (match = /^\/v1\/friends\/([^/]+)$/.exec(path))) return respondFriend(env, user, match[1], (await jsonBody(request)).action);
  if (method === 'GET' && path === '/v1/blocks') return listBlocks(env, user.uid);
  if (method === 'POST' && path === '/v1/blocks') {
    const body = await jsonBody(request), result = await blockUser(env, user, body);
    return { ...result, ...(await invalidateBlockedVoice(env, user.uid, body.userId)), ...(await invalidateQueueBlock(env, user.uid, body.userId)) };
  }
  if (method === 'DELETE' && (match = /^\/v1\/blocks\/([^/]+)$/.exec(path))) return unblockUser(env, user, match[1]);
  if (method === 'POST' && path === '/v1/groups') return createGroup(env, user, await jsonBody(request));
  if ((match = /^\/v1\/groups\/([^/]+)$/.exec(path))) {
    if (method === 'GET') return getGroup(env, user, match[1]);
    if (method === 'PATCH') return renameGroup(env, user, match[1], await jsonBody(request));
  }
  if (method === 'POST' && (match = /^\/v1\/groups\/([^/]+)\/members$/.exec(path))) return addGroupMembers(env, user, match[1], await jsonBody(request));
  if (method === 'DELETE' && (match = /^\/v1\/groups\/([^/]+)\/members\/([^/]+)$/.exec(path))) {
    const result = await removeGroupMember(env, user, match[1], match[2]);
    return { ...result, ...(await invalidateGroupVoice(env, match[1], match[2])) };
  }
  if (method === 'POST' && path === '/v1/servers') return createServer(env, user, await jsonBody(request));
  if (method === 'GET' && (match = /^\/v1\/servers\/([^/]+)\/voice-presence$/.exec(path))) return serverVoicePresence(env, user, match[1]);
  if ((match = /^\/v1\/servers\/([^/]+)$/.exec(path))) {
    if (method === 'GET') return getServer(env, user, match[1]);
    if (method === 'PATCH') return updateServer(env, user, match[1], await jsonBody(request));
  }
  if (method === 'POST' && (match = /^\/v1\/servers\/([^/]+)\/channels$/.exec(path))) return createChannel(env, user, match[1], await jsonBody(request));
  if (method === 'POST' && (match = /^\/v1\/servers\/([^/]+)\/invites$/.exec(path))) return createInvite(env, user, match[1]);
  if (method === 'POST' && path === '/v1/invites/join') return joinInvite(env, user, await jsonBody(request));
  if (method === 'POST' && path === '/v1/dms') return directMessage(env, user, await jsonBody(request));
  if (method === 'POST' && (match = /^\/v1\/servers\/([^/]+)\/roles$/.exec(path))) { const body = await jsonBody(request); return withVoiceInvalidation(env, match[1], () => createRole(env, user, match[1], body)); }
  if ((match = /^\/v1\/servers\/([^/]+)\/roles\/([^/]+)$/.exec(path))) {
    if (method === 'PATCH') { const body = await jsonBody(request); return withVoiceInvalidation(env, match[1], () => updateRole(env, user, match[1], match[2], body)); }
    if (method === 'DELETE') return withVoiceInvalidation(env, match[1], () => deleteRole(env, user, match[1], match[2]));
  }
  if (method === 'PUT' && (match = /^\/v1\/servers\/([^/]+)\/members\/([^/]+)\/roles$/.exec(path))) { const body = await jsonBody(request); return withVoiceInvalidation(env, match[1], () => setMemberRoles(env, user, match[1], match[2], body), { uid: match[2] }); }
  if (method === 'POST' && (match = /^\/v1\/servers\/([^/]+)\/members\/([^/]+)\/moderate$/.exec(path))) { const body = await jsonBody(request); return withVoiceInvalidation(env, match[1], () => moderateMember(env, user, match[1], match[2], body), { uid: match[2] }); }
  if (method === 'POST' && (match = /^\/v1\/servers\/([^/]+)\/members\/([^/]+)\/voice-mute$/.exec(path))) return setServerVoiceMute(env, user, match[1], match[2], await jsonBody(request));
  if (method === 'GET' && (match = /^\/v1\/servers\/([^/]+)\/bans$/.exec(path))) return listBans(env, user, match[1]);
  if (method === 'DELETE' && (match = /^\/v1\/servers\/([^/]+)\/bans\/([^/]+)$/.exec(path))) return withVoiceInvalidation(env, match[1], () => unbanMember(env, user, match[1], match[2]), { uid: match[2] });
  if ((match = /^\/v1\/channels\/([^/]+)\/permissions$/.exec(path))) {
    if (method === 'GET') return getChannelPermissions(env, user, match[1]);
    if (method === 'PUT') { const body = await jsonBody(request); return invalidateChannelVoice(env, match[1], () => setChannelPermissions(env, user, match[1], body)); }
  }
  if (method === 'POST' && (match = /^\/v1\/channels\/([^/]+)\/voice-ticket$/.exec(path))) return issueVoiceTicket(request, env, user, match[1]);
  if (method === 'POST' && (match = /^\/v1\/channels\/([^/]+)\/voice-lease$/.exec(path))) return renewVoiceLease(env, user, match[1], await jsonBody(request));
  if (method === 'POST' && (match = /^\/v1\/channels\/([^/]+)\/messages\/([^/]+)\/reactions$/.exec(path))) return reactToMessage(env, user, match[1], match[2], await jsonBody(request));
  if ((match = /^\/v1\/channels\/([^/]+)\/messages$/.exec(path))) {
    if (method === 'GET') return getMessages(env, user, match[1], url);
    if (method === 'POST') return sendMessage(env, user, match[1], await jsonBody(request));
  }
  if ((match = /^\/v1\/channels\/([^/]+)\/messages\/([^/]+)$/.exec(path))) {
    if (method === 'PATCH') return changeMessage(env, user, match[1], match[2], await jsonBody(request), false);
    if (method === 'DELETE') return changeMessage(env, user, match[1], match[2], {}, true);
  }
  fail(404, 'not_found', 'This API endpoint does not exist.');
}
export async function route(request, env, url, user) {
  const result = await dispatchRoute(request, env, url, user);
  if (result && !(result instanceof Response) && Object.hasOwn(result, 'status')) return { ...result, status: statusForViewer(env, user, result.status) };
  return result;
}
function responseHeaders(origin, allowed) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'Origin' };
  if (origin && allowed) headers['access-control-allow-origin'] = origin;
  return headers;
}
export async function handleRequest(request, env) {
  const origin = request.headers.get('origin');
  const allowedOrigins = String(env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  const allowed = !origin || allowedOrigins.includes(origin), headers = responseHeaders(origin, allowed);
  try {
    if (!allowed) fail(403, 'origin_not_allowed', 'This website origin is not configured for GambCord.');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'access-control-allow-headers': 'Authorization, Content-Type, X-File-Name', 'access-control-max-age': '86400' } });
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') return Response.json({ ok: true, app: 'GambCord', version: API_VERSION }, { headers });
    if (!env.DB || !env.FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID.startsWith('REPLACE_')) fail(503, 'setup_required', 'The GambCord backend still needs configuration.');
    const recovery = /^\/v1\/recovery\/(password|username)\/?$/.exec(url.pathname);
    if (request.method === 'POST' && recovery) return Response.json(await recoverAccount(request, env, recovery[1]), { status: 202, headers });
    if (/^\/v1\/minecraft\/queue\/?$/.test(url.pathname)) return await upgradeMinecraftQueue(request, env);
    const voiceUpgrade = /^\/v1\/voice\/([^/]+)$/.exec(url.pathname);
    if (voiceUpgrade) return await upgradeVoice(request, env, voiceUpgrade[1]);
    const claims = await verifyFirebaseToken(request, env);
    await limitApi(env, claims.sub, request.method, url.pathname);
    if (request.method === 'POST' && /^\/v1\/register\/?$/.test(url.pathname)) {
      const result = await registerUser(env, claims, await jsonBody(request));
      await rememberRecoveryEmail(env, claims);
      return Response.json(result, { headers });
    }
    const user = await ensureUser(env, claims);
    await rememberRecoveryEmail(env, claims);
    const result = await route(request, env, url, user);
    if (result instanceof Response) {
      const merged = new Headers(result.headers);
      for (const [name, value] of Object.entries(headers)) if (!['content-type', 'cache-control'].includes(name) || !merged.has(name)) merged.set(name, value);
      return new Response(result.body, { status: result.status, statusText: result.statusText, headers: merged });
    }
    return Response.json(result, { headers });
  } catch (error) {
    const known = error instanceof HttpError, storageError = /D1|database|SQLITE|storage|quota/i.test(error?.message || '');
    const status = known ? error.status : storageError ? 503 : 500;
    const code = known ? error.code : storageError ? 'backup_unavailable' : 'internal_error';
    const message = known ? error.message : storageError
      ? 'The durable database is temporarily unavailable or at capacity. Sending is paused; please retry later.'
      : 'GambCord could not complete that request. Please try again.';
    if (!known) console.error('GambCord request failed', { name: error?.name || 'Error', code });
    if (error.retryAfter) headers['retry-after'] = String(error.retryAfter);
    return Response.json({ error: { code, message, ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) } }, { status, headers });
  }
}
export default { fetch: handleRequest };
