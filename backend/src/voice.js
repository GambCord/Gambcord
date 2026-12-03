import { HttpError, fail, randomCode, randomId, validateId, timedFetch, jsonBody } from './common.js';
import { channelAccess, recheckChannelRead, visibleChannels, requireNotTimedOut, serverContext, requirePermission, memberState, requireLowerMember, serverMutation } from './permissions.js';
import { enrichProfiles } from './social.js';
import { isQueueChannel, getQueueVoiceAuthorization } from './queue.js';

// Signaling only: audio/video never passes through D1, Firestore or this Worker.
// SQLite-backed Durable Objects and the hibernating WebSocket API work on Free.
export const VOICE_PROTOCOL = 4;
export const VOICE_LIMITS = Object.freeze({ ticketMs: 30000, leaseMs: 90000, renewAfterMs: 45000, sessionMs: 55 * 60000,
  maxPeers: 6, dmMaxPeers: 2, packetBytes: 32768, sdpBytes: 24576, candidates: 16,
  messagesPerMinute: 120, messagesPerTenSeconds: 40, ticketsPerMinute: 10, ticketsPerDay: 30 });
const STUN = Object.freeze({ urls: 'stun:stun.cloudflare.com:3478' });
const TICKET_PATTERN = /^[A-Za-z0-9_-]{44}$/;
const ROOM_PATTERN = /^[sdq]\.[A-Za-z0-9_-]{1,128}$/;
const encoder = new TextEncoder();
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const day = now => Math.floor(now / 86400000);
const equalPermissions = (a, b) => ['speak','share','camera','serverMuted'].every(key => a?.[key] === b?.[key]);
const channelRevision = channel => Number(channel.context?.authRevision ?? channel.direct_auth_revision ?? 0);
const muteOnlyChange = (a,b) => a?.share===b?.share && a?.camera===b?.camera && a?.serverMuted!==b?.serverMuted;
function requireVoiceChannel(channel) {
  if (channel.server_id && channel.kind !== 'voice') fail(400, 'voice_channel_required', 'Choose a dedicated voice channel to join server voice. Direct messages and groups have their own call button.');
  if (!channel.server_id && !['dm','group'].includes(channel.kind)) fail(400, 'voice_channel_required', 'This conversation does not support calls.');
  if (channel.context) requireNotTimedOut(channel.context);
}
async function serverVoiceState(env, serverId, uid = '') {
  const row = await env.DB.prepare(`SELECT s.auth_revision,COALESCE(v.revision,0) AS mute_revision,
    EXISTS(SELECT 1 FROM server_voice_mutes m WHERE m.server_id=s.server_id AND m.user_id=?) AS muted
    FROM server_settings s LEFT JOIN server_voice_revisions v ON v.server_id=s.server_id WHERE s.server_id=?`).bind(uid,serverId).first();
  if (!row) fail(403,'server_not_found','This server is no longer available.');
  const rawRevision=Number(row.auth_revision),muteRevision=Number(row.mute_revision);
  return {authRevision:rawRevision-muteRevision,muteRevision,rawRevision,serverMuted:Boolean(row.muted)};
}
async function authorizationFor(env, uid, channel) {
  const state=channel.server_id ? await serverVoiceState(env,channel.server_id,uid)
    : {authRevision:channelRevision(channel),muteRevision:0,rawRevision:channelRevision(channel),serverMuted:false};
  if (state.rawRevision!==channelRevision(channel)) fail(409,'permissions_changed','Voice permissions changed while being checked. Please try again.');
  const publish=Boolean(channel.permissions.sendMessages),media=Boolean(publish && channel.permissions.embedLinks);
  return {authRevision:state.authRevision,muteRevision:state.muteRevision,
    permissions:{speak:publish && !state.serverMuted,share:media,camera:media,serverMuted:state.serverMuted}};
}
async function blockedIds(env, uid, channel) {
  // Only current community members can join a room. Restrict pair lookups to
  // that bounded set; an account may have arbitrarily many incoming blocks.
  const members = channel.server_id
    ? await env.DB.prepare('SELECT user_id FROM memberships WHERE server_id=? LIMIT 100').bind(channel.server_id).all()
    : await env.DB.prepare('SELECT user_id FROM dm_members WHERE channel_id=? LIMIT 10').bind(channel.id).all();
  const ids = members.results.map(row => row.user_id).filter(id => id !== uid), result = new Set();
  for (let start = 0; start < ids.length; start += 40) {
    const batch = ids.slice(start,start+40), marks = batch.map(() => '?').join(',');
    const rows = await env.DB.prepare(`SELECT blocked_id AS id FROM user_blocks WHERE blocker_id=? AND blocked_id IN (${marks})
      UNION SELECT blocker_id AS id FROM user_blocks WHERE blocker_id IN (${marks}) AND blocked_id=?`).bind(uid,...batch,...batch,uid).all();
    for (const row of rows.results) result.add(row.id);
  }
  return [...result];
}
const canConnect = (a,b) => !(a.blockedPeerIds || []).includes(b.uid) && !(b.blockedPeerIds || []).includes(a.uid);

function compactProfile(profile, uid) {
  return { id: uid, uid, displayName: profile.displayName, handle: profile.handle, color: profile.color, avatarUrl: profile.avatarUrl || '', avatarAssetId:profile.avatarAssetId||null, effect: profile.effect || 'none' };
}
const roomKey = channel => channel.server_id ? `s.${channel.server_id}` : `d.${channel.id}`;

function requireVoice(env) {
  if (!env.VOICE_ROOMS || env.VOICE_ENABLED === 'false') fail(503, 'voice_not_configured', 'Voice chat needs the updated GambCord Worker and its Voice Rooms binding.');
}
async function roomCall(env, key, path, body) {
  requireVoice(env);
  const stub = env.VOICE_ROOMS.get(env.VOICE_ROOMS.idFromName(key));
  let timer;
  try {
    const response = await Promise.race([
      stub.fetch(new Request(`https://voice.internal${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new HttpError(503, 'voice_unavailable', 'Voice signaling is temporarily unavailable. Please rejoin later.')), 5000); })
    ]);
    const result = await response.json();
    if (!response.ok) fail(response.status, result.error?.code || 'voice_unavailable', result.error?.message || 'Voice signaling is unavailable.', result.error?.retryAfter);
    return result;
  } finally { clearTimeout(timer); }
}
async function iceServers(env) {
  if (!env.TURN_KEY_ID && !env.TURN_API_TOKEN) return { iceServers: [STUN], relayAvailable: false };
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(env.TURN_KEY_ID || '') || !env.TURN_API_TOKEN) fail(503, 'turn_not_configured', 'The optional voice relay needs both TURN_KEY_ID and TURN_API_TOKEN Worker secrets.');
  let response, data;
  try {
    response = await timedFetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { authorization: `Bearer ${env.TURN_API_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: 3600 })
    });
    if (!response.ok) throw new Error('Relay unavailable');
    data = await response.json();
  } catch { fail(503, 'turn_unavailable', 'The configured voice relay could not issue temporary credentials. Please retry later.', 15); }
  if (!Array.isArray(data.iceServers) || data.iceServers.length > 8) fail(503, 'turn_unavailable', 'The voice relay returned an invalid configuration.');
  const servers = [];
  for (const entry of data.iceServers) {
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).filter(url => typeof url === 'string' && /^(?:stun:stun|turns?:turn)\.cloudflare\.com:(?:3478|443|5349|80)(?:\?transport=(?:udp|tcp))?$/.test(url));
    if (!urls.length) continue;
    const relay = urls.some(url => url.startsWith('turn'));
    if (relay && (typeof entry.username !== 'string' || entry.username.length > 1024 || typeof entry.credential !== 'string' || entry.credential.length > 1024)) fail(503, 'turn_unavailable', 'The voice relay returned invalid temporary credentials.');
    servers.push({ urls, ...(relay ? { username: entry.username, credential: entry.credential } : {}) });
  }
  if (!servers.some(server => server.urls.some(url => url.startsWith('turn')))) fail(503, 'turn_unavailable', 'The voice relay returned no usable relay servers.');
  return { iceServers: servers, relayAvailable: true };
}

// One bounded read for the selected server, rather than joining every room or
// polling each channel. The Durable Object is authoritative for live sockets;
// D1 remains authoritative for who may see them. No Firestore request is made.
export async function serverVoicePresence(env, user, serverId) {
  requireVoice(env);
  const context = await serverContext(env, user.uid, serverId);
  const channels = (await visibleChannels(env, context)).filter(channel => channel.kind === 'voice').slice(0, 20);
  const snapshot = channels.length
    ? await roomCall(env, `s.${serverId}`, '/presence', { channelIds: channels.map(channel => channel.id) })
    : { channels: [] };
  // A failed revocation notification must not leave kicked, banned, timed-out,
  // disabled or blocked people visible until their voice lease expires.
  // Keep the privacy/member result and revision check in one D1 transaction so
  // a concurrent incoming or outgoing block cannot land between those reads.
  const [members, revision] = await env.DB.batch([env.DB.prepare(`SELECT m.user_id FROM memberships m JOIN users u ON u.uid=m.user_id
    WHERE m.server_id=? AND u.disabled=0
      AND NOT EXISTS(SELECT 1 FROM server_bans b WHERE b.server_id=m.server_id AND b.user_id=m.user_id)
      AND NOT EXISTS(SELECT 1 FROM server_timeouts t WHERE t.server_id=m.server_id AND t.user_id=m.user_id AND t.until_at>?)
      AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=m.user_id) OR (b.blocked_id=? AND b.blocker_id=m.user_id))
    ORDER BY m.user_id LIMIT 100`).bind(serverId, Date.now(), user.uid, user.uid),
    env.DB.prepare('SELECT auth_revision FROM server_settings WHERE server_id=?').bind(serverId)]);
  const allowedMembers = new Set(members.results.map(member => member.user_id));
  // Permission revisions fence the entire read. Return no stale roster after a
  // concurrent kick/ban/override, rather than retrying unbounded authorization.
  const current = revision.results[0];
  if (!current || Number(current.auth_revision) !== context.authRevision) fail(409, 'permissions_changed', 'Server access changed while loading voice members. Refresh the server.');
  const byChannel = new Map((Array.isArray(snapshot.channels) ? snapshot.channels : []).map(channel => [channel.channelId, channel]));
  return { serverId, updatedAt: Date.now(), pollAfterMs: 30000,
    channels: channels.map(channel => ({ channelId: channel.id,
      participants: (byChannel.get(channel.id)?.participants || []).filter(peer => allowedMembers.has(peer.id)).slice(0, VOICE_LIMITS.maxPeers) })) };
}

export async function issueVoiceTicket(request, env, user, channelId) {
  requireVoice(env);
  const body = await jsonBody(request);
  if (body.protocolVersion !== VOICE_PROTOCOL) fail(426, 'voice_upgrade_required', 'Refresh GambCord to v4 before joining voice or using a camera.');
  if (isQueueChannel(channelId)) {
    const access=await getQueueVoiceAuthorization(env,user.uid,channelId);
    const payload={channelId,uid:user.uid,profile:compactProfile(access.profile,user.uid),permissions:access.permissions,authRevision:0,muteRevision:0,protocolVersion:VOICE_PROTOCOL,maxPeers:2};
    const ticket=await roomCall(env,'q.'+access.matchId,'/ticket',payload);
    await getQueueVoiceAuthorization(env,user.uid,channelId);
    const relay=await iceServers(env),url=new URL(request.url);url.protocol=url.protocol==='http:'?'ws:':'wss:';url.pathname='/v1/voice/q.'+access.matchId;url.search='';url.hash='';
    return {...ticket,protocolVersion:VOICE_PROTOCOL,wsUrl:url.href,...relay,permissions:access.permissions,maxPeers:2,renewAfterMs:VOICE_LIMITS.renewAfterMs};
  }
  let channel = await channelAccess(env, user.uid, channelId);
  requireVoiceChannel(channel);
  const profile = (await enrichProfiles(env, [user]))[0];
  const payload = { channelId: channel.id, uid: user.uid, profile: compactProfile(profile, user.uid), ...(await authorizationFor(env,user.uid,channel)), protocolVersion: VOICE_PROTOCOL, maxPeers: channel.kind === 'dm' ? VOICE_LIMITS.dmMaxPeers : VOICE_LIMITS.maxPeers };
  const ticket = await roomCall(env, roomKey(channel), '/ticket', payload);
  // A concurrent moderation commit can complete while the DO request runs.
  // The DO revision barrier rejects old issue/renew calls; this final D1 check
  // also catches a commit whose revocation notification is still in flight.
  channel = await recheckChannelRead(env, user.uid, channel);
  if (channel.context) requireNotTimedOut(channel.context);
  const fresh=await authorizationFor(env,user.uid,channel);
  if (fresh.authRevision !== payload.authRevision || fresh.muteRevision !== payload.muteRevision || !equalPermissions(fresh.permissions,payload.permissions)) fail(409, 'permissions_changed', 'Server permissions changed while joining voice. Please try again.');
  const relay = await iceServers(env);
  const url = new URL(request.url);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  url.pathname = `/v1/voice/${roomKey(channel)}`; url.search = ''; url.hash = '';
  return { ...ticket, protocolVersion: VOICE_PROTOCOL, wsUrl: url.href, ...relay, permissions: payload.permissions, maxPeers: payload.maxPeers, renewAfterMs: VOICE_LIMITS.renewAfterMs };
}
export async function renewVoiceLease(env, user, channelId, body) {
  requireVoice(env); validateId(body.connectionId);
  if (body.protocolVersion !== VOICE_PROTOCOL) fail(426, 'voice_upgrade_required', 'Refresh GambCord to v4 before rejoining this call.');
  if (isQueueChannel(channelId)) {
    try {
      const access=await getQueueVoiceAuthorization(env,user.uid,channelId);
      const result=await roomCall(env,'q.'+access.matchId,'/renew',{uid:user.uid,channelId,connectionId:body.connectionId,permissions:access.permissions,authRevision:0,muteRevision:0,blockedIds:[],protocolVersion:VOICE_PROTOCOL});
      await getQueueVoiceAuthorization(env,user.uid,channelId);return result;
    }catch(error){if(error.status===403||error.status===404)await roomCall(env,'q.'+channelId.slice(6),'/disconnect',{uid:user.uid,channelId,connectionId:body.connectionId}).catch(()=>{});throw error;}
  }
  // One bounded retry handles a mute commit overtaking a lease in either
  // direction. A role/access revision still revokes through the normal barrier.
  for (let attempt=0;attempt<2;attempt++) {
    try {
      let channel=await channelAccess(env,user.uid,channelId);requireVoiceChannel(channel);
      const authorization=await authorizationFor(env,user.uid,channel);
      const result=await roomCall(env,roomKey(channel),'/renew',{uid:user.uid,channelId,connectionId:body.connectionId,
        ...authorization,blockedIds:await blockedIds(env,user.uid,channel),protocolVersion:VOICE_PROTOCOL});
      channel=await recheckChannelRead(env,user.uid,channel);requireVoiceChannel(channel);
      const fresh=await authorizationFor(env,user.uid,channel);
      if (fresh.authRevision!==authorization.authRevision) fail(409,'permissions_changed','Your voice permissions changed. Rejoin the call.');
      if (!equalPermissions(result.permissions,fresh.permissions)) fail(409,'voice_mute_changed','Your server mute setting changed during renewal. Refreshing voice access.');
      return result;
    } catch(error) {
      if (attempt===0 && ['permissions_changed','voice_mute_changed'].includes(error.code)) continue;
      if (error.status===403 || error.status===404) {
        const row=await env.DB.prepare('SELECT id,kind,server_id FROM channels WHERE id=?').bind(channelId).first();
        if (row) await roomCall(env,roomKey(row),'/disconnect',{uid:user.uid,channelId,connectionId:body.connectionId}).catch(()=>{});
      }
      throw error;
    }
  }
}

// Wrap committed permission/moderation mutations. A failed DO notification must
// not pretend the completed D1 mutation was rolled back. Leases are the bounded
// fail-closed fallback and the response explicitly reports the delay.
export async function withVoiceInvalidation(env, serverId, change, scope = {}) {
  const result = await change();
  if (!env.VOICE_ROOMS || env.VOICE_ENABLED === 'false') return result;
  try {
    const state=await serverVoiceState(env,serverId);
    await roomCall(env, `s.${serverId}`, '/invalidate', { authRevision:state.authRevision,muteRevision:state.muteRevision, ...scope });
    return result;
  } catch {
    return { ...result, voiceWarning: 'The change is saved. Voice disconnection may take up to 90 seconds while the signaling service reconnects.' };
  }
}
export async function invalidateChannelVoice(env, channelId, change) {
  const row = await env.DB.prepare('SELECT server_id FROM channels WHERE id=?').bind(channelId).first();
  return row?.server_id ? withVoiceInvalidation(env, row.server_id, change, { channelId }) : change();
}
export async function setServerVoiceMute(env, user, serverId, targetId, body) {
  if (typeof body.muted !== 'boolean') fail(400,'invalid_voice_mute','Choose whether to server-mute this member.');
  const context = await serverContext(env,user.uid,serverId);
  requireNotTimedOut(context); requirePermission(context,'timeoutMembers');
  const member = await memberState(env,context,targetId); requireLowerMember(context,member);
  await serverMutation(env,context,guard => [body.muted
    ? env.DB.prepare(`INSERT OR IGNORE INTO server_voice_mutes(server_id,user_id,by_id,created_at) SELECT ?,?,?,? WHERE ${guard}`).bind(serverId,targetId,user.uid,Date.now())
    : env.DB.prepare(`DELETE FROM server_voice_mutes WHERE server_id=? AND user_id=? AND ${guard}`).bind(serverId,targetId)]);
  const actual = Boolean(await env.DB.prepare('SELECT 1 AS muted FROM server_voice_mutes WHERE server_id=? AND user_id=?').bind(serverId,targetId).first());
  const result = { ok:true,userId:targetId,voiceMuted:actual };
  if (!env.VOICE_ROOMS || env.VOICE_ENABLED === 'false') return result;
  try {
    const key = `s.${serverId}`, sessions = await roomCall(env,key,'/sessions',{uid:targetId});
    let update = {uid:targetId}, checkedRevision = null;
    if (sessions.session) {
      const channel = await channelAccess(env,targetId,sessions.session.channelId);
      requireVoiceChannel(channel);
      update = {...update,...sessions.session,...(await authorizationFor(env,targetId,channel))};
      checkedRevision = channelRevision(channel);
    }
    const state=await serverVoiceState(env,serverId);
    if (checkedRevision !== null && checkedRevision !== state.rawRevision) fail(409,'permissions_changed','Server permissions changed while updating voice.');
    await roomCall(env,key,'/mute',{...update,authRevision:state.authRevision,muteRevision:state.muteRevision});
    return result;
  } catch { return {...result,voiceWarning:'The server mute setting is saved. Voice may take up to 90 seconds to refresh access, or the member may need to rejoin.'}; }
}

export async function invalidateBlockedVoice(env, a, b) {
  if (!env.VOICE_ROOMS || env.VOICE_ENABLED === 'false') return {};
  const row = await env.DB.prepare("SELECT id FROM channels WHERE kind='dm' AND dm_key=?").bind(JSON.stringify([a,b].sort())).first();
  if (!row) return {};
  try { await roomCall(env,`d.${row.id}`,'/invalidate',{authRevision:0,channelId:row.id}); return {}; }
  catch { return {voiceWarning:'The block is saved. An existing direct call may take up to 90 seconds to lose access.'}; }
}

export async function invalidateGroupVoice(env, channelId, targetId) {
  if (!env.VOICE_ROOMS || env.VOICE_ENABLED === 'false') return {};
  const row = await env.DB.prepare('SELECT auth_revision FROM channel_extras WHERE channel_id=?').bind(channelId).first();
  try { await roomCall(env,`d.${channelId}`,'/invalidate',{authRevision:Number(row?.auth_revision ?? 0),channelId,...(targetId ? {uid:targetId} : {})}); return {}; }
  catch { return {voiceWarning:'The group change is saved. Voice access may take up to 90 seconds to refresh.'}; }
}

export async function upgradeVoice(request, env, key) {
  requireVoice(env);
  const origin = request.headers.get('origin');
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim());
  if (!origin || !allowed.includes(origin)) fail(403, 'origin_not_allowed', 'This website origin cannot connect to GambCord voice.');
  if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') fail(426, 'websocket_required', 'Connect using a WebSocket.');
  const ticket = new URL(request.url).searchParams.get('ticket');
  if (!ROOM_PATTERN.test(key) || !TICKET_PATTERN.test(ticket || '')) fail(401, 'invalid_voice_ticket', 'This voice ticket is invalid or expired. Rejoin the call.');
  const stub = env.VOICE_ROOMS.get(env.VOICE_ROOMS.idFromName(key));
  // Only the one fixed upgrade path is exposed. Internal ticket, renew and
  // invalidation routes can only be reached through the trusted Worker binding.
  return stub.fetch(new Request(`https://voice.internal/connect?ticket=${encodeURIComponent(ticket)}`, { headers: { Upgrade: 'websocket' } }));
}

function publicPeer(data) {
  return { id: data.uid, profile: data.profile, permissions: data.permissions, muted: data.muted, deafened: data.deafened, sharing: data.sharing, cameraOn: data.cameraOn === true };
}
function jsonError(error) {
  const known = error instanceof HttpError;
  return Response.json({ error: { code: known ? error.code : 'voice_unavailable', message: known ? error.message : 'Voice signaling is unavailable.',
    ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) } }, { status: known ? error.status : 503, headers: { 'cache-control': 'no-store' } });
}
function attachment(socket) { try { return socket.deserializeAttachment(); } catch { return null; } }
function send(socket, message) { try { socket.send(JSON.stringify(message)); return true; } catch { return false; } }
function persist(socket, data) {
  // GambCord uses a compact 2KiB attachment budget. Block IDs only include
  // current peers (at most five); long avatar URLs fall back to initials.
  if (encoder.encode(JSON.stringify(data)).length > 1900 && data.profile) data.profile.avatarUrl = '';
  if (encoder.encode(JSON.stringify(data)).length > 2048) fail(400,'voice_profile_too_large','Your profile is too large for a voice session.');
  socket.serializeAttachment(data);
}

// Exported separately so protocol tests can exercise real validation without a
// browser or fabricated WebRTC transport. The four audio/video/audio/video
// slots are microphone, screen, optional screen audio and camera respectively.
export function validateVoiceSignal(message, permissions) {
  if (typeof message.to !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(message.to)) fail(400, 'invalid_signal', 'Choose a connected peer.');
  if (message.negotiationId != null && (typeof message.negotiationId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(message.negotiationId))) fail(400,'invalid_signal','Invalid negotiation identifier.');
  if (own(message, 'description') === own(message, 'candidates')) fail(400, 'invalid_signal', 'A signal contains a description or ICE candidates.');
  if (own(message, 'description')) {
    const description = message.description;
    if (!description || !['offer', 'answer'].includes(description.type) || typeof description.sdp !== 'string' || encoder.encode(description.sdp).length > VOICE_LIMITS.sdpBytes || /[\u0000\u000b\u000c\u000e-\u001f\u007f]/.test(description.sdp)) fail(400, 'invalid_signal', 'Invalid session description.');
    const lines = description.sdp.split(/\r?\n/);
    if (lines[0] !== 'v=0') fail(400, 'invalid_signal', 'Invalid session description.');
    let sessionDirection = 'sendrecv', current = null; const sections = [];
    for (const line of lines) {
      if (line.startsWith('m=')) {
        const parts = line.slice(2).split(' '); current = { kind: parts[0], port: parts[1], direction: sessionDirection, explicitDirection: false }; sections.push(current);
      } else if (/^a=(?:sendrecv|sendonly|recvonly|inactive)$/.test(line)) {
        if (current) { if (current.explicitDirection) fail(400, 'invalid_signal', 'Duplicate media directions are not supported.'); current.direction = line.slice(2); current.explicitDirection = true; }
        else sessionDirection = line.slice(2);
      }
    }
    if (sections.length !== 4 || sections[0].kind !== 'audio' || sections[1].kind !== 'video' || sections[2].kind !== 'audio' || sections[3].kind !== 'video') fail(400, 'invalid_signal', 'GambCord v4 calls require microphone, screen, screen audio and camera media slots.');
    for (let i = 0; i < sections.length; i++) {
      const section = sections[i], enabled = i === 0 ? permissions.speak : i === 1 ? permissions.share : i === 2 ? permissions.share && permissions.speak : permissions.camera;
      if (['sendrecv', 'sendonly'].includes(section.direction) && !enabled) {
        if ((i === 0 || i === 2) && permissions.serverMuted) fail(403,'voice_server_muted','A moderator has server-muted you. Outgoing audio is disabled.');
        fail(403, 'voice_permission_denied', i === 0 ? 'Your channel permissions allow listening only.' : i === 3 ? 'You do not have permission to use a camera.' : 'You do not have permission to share your screen.');
      }
    }
    return { type: 'signal', to: message.to, ...(message.negotiationId ? {negotiationId:message.negotiationId} : {}), description: { type: description.type, sdp: description.sdp } };
  }
  if (!Array.isArray(message.candidates) || message.candidates.length < 1 || message.candidates.length > VOICE_LIMITS.candidates) fail(400, 'invalid_signal', 'Send at most 16 ICE candidates at a time.');
  const candidates = message.candidates.map(candidate => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || typeof candidate.candidate !== 'string' || candidate.candidate.length > 2048 || /[\r\n\u0000]/.test(candidate.candidate) || (candidate.sdpMid != null && (typeof candidate.sdpMid !== 'string' || candidate.sdpMid.length > 128)) || (candidate.sdpMLineIndex != null && (!Number.isInteger(candidate.sdpMLineIndex) || candidate.sdpMLineIndex < 0 || candidate.sdpMLineIndex > 3)) || (candidate.usernameFragment != null && (typeof candidate.usernameFragment !== 'string' || candidate.usernameFragment.length > 256))) fail(400, 'invalid_signal', 'Invalid ICE candidate.');
    return { candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? null,
      ...(candidate.usernameFragment == null ? {} : { usernameFragment: candidate.usernameFragment }) };
  });
  return { type: 'signal', to: message.to, candidates };
}

export class GambCordVoiceRoom {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    // Keep application ping/pong in webSocketMessage so heartbeats share the
    // same abuse limits as SDP and ICE. acceptWebSocket still allows hibernation
    // between events; an automatic response would bypass those limits.
  }
  sockets(channelId = null) { return this.ctx.getWebSockets().filter(socket => { const data = attachment(socket); return data && !data.closed && (!channelId || data.channelId === channelId); }); }
  broadcast(channelId, message, except = null) {
    for (const socket of this.sockets(channelId)) if (socket !== except) {
      if (message.type === 'peer-left') { const data=attachment(socket); data.blockedPeerIds=(data.blockedPeerIds || []).filter(uid => uid!==message.peerId); persist(socket,data); }
      send(socket,message);
    }
  }
  disconnect(socket, code, reason) {
    const data = attachment(socket); if (!data || data.closed) return;
    data.closed = true; persist(socket,data);
    send(socket, { type: 'error', code: code === 4008 ? 'voice_rate_limited' : code === 4000 ? 'voice_lease_expired' : 'voice_access_changed', message: reason });
    try { socket.close(code, reason.slice(0, 100)); } catch {}
    this.broadcast(data.channelId, { type: 'peer-left', peerId: data.uid, reason }, socket);
  }
  updatePermissions(socket, value) {
    const data = attachment(socket); if (!data || data.closed) return;
    data.permissions = value;
    if (!value.speak) data.muted = true;
    if (!value.share) data.sharing = false;
    if (!value.camera) data.cameraOn = false;
    persist(socket,data);
    send(socket,{type:'permissions',permissions:value});
    this.broadcast(data.channelId,{type:'peer-permissions',peerId:data.uid,permissions:value,muted:data.muted,sharing:data.sharing,cameraOn:data.cameraOn},socket);
  }
  updateBlocks(socket, ids) {
    const data = attachment(socket); if (!data || data.closed) return;
    const blocked = new Set(ids || []), peers = this.sockets(data.channelId).filter(peer => peer !== socket);
    for (const peer of peers) {
      const target = attachment(peer), allowedBefore = canConnect(data,target), deny = blocked.has(target.uid);
      data.blockedPeerIds = (data.blockedPeerIds || []).filter(uid => uid !== target.uid);
      target.blockedPeerIds = (target.blockedPeerIds || []).filter(uid => uid !== data.uid);
      if (deny) { data.blockedPeerIds.push(target.uid); target.blockedPeerIds.push(data.uid); }
      persist(peer,target);
      if (allowedBefore && deny) {
        send(socket,{type:'peer-left',peerId:target.uid,reason:'This peer connection is blocked.'});
        send(peer,{type:'peer-left',peerId:data.uid,reason:'This peer connection is blocked.'});
      } else if (!allowedBefore && !deny) {
        send(socket,{type:'peer-joined',peer:publicPeer(target)});
        send(peer,{type:'peer-joined',peer:publicPeer(data)});
      }
    }
    data.blockedPeerIds = (data.blockedPeerIds || []).filter(uid => peers.some(peer => attachment(peer).uid === uid));
    persist(socket,data);
  }
  async scheduleAlarm() {
    const times = this.sockets().map(socket => attachment(socket).expiresAt);
    const tickets = await this.ctx.storage.get('tickets') || {};
    times.push(...Object.values(tickets).map(ticket => ticket.expiresAt));
    const control=await this.ctx.storage.get('control');
    if(control?.queueCleanupAt)times.push(control.queueCleanupAt);
    if (!times.length) { await this.ctx.storage.deleteAlarm(); return; }
    await this.ctx.storage.setAlarm(Math.max(Date.now() + 100, Math.min(...times)));
  }
  expireSockets(now = Date.now()) {
    for (const socket of this.sockets()) {
      const data = attachment(socket);
      if (data.protocolVersion !== VOICE_PROTOCOL) { this.disconnect(socket,4003,'GambCord voice was updated. Refresh the page and rejoin.'); continue; }
      if (data.expiresAt <= now || data.sessionEndsAt <= now) this.disconnect(socket, 4000, data.sessionEndsAt <= now ? 'This call reached its 55 minute limit. Rejoin to continue.' : 'Voice access expired. Rejoin the call.');
    }
  }
  async record() { return await this.ctx.storage.get('control') || { revision: -1, muteRevision:0, day: day(Date.now()), rates: {} }; }
  async advanceRevision(record, revision, scope = null) {
    if (!Number.isSafeInteger(revision) || revision < 0) fail(400, 'invalid_revision', 'Invalid voice authorization revision.');
    if (revision < record.revision) fail(409, 'permissions_changed', 'Server permissions changed. Please rejoin voice.');
    if (revision === record.revision && scope === null) return;
    const matches = item => (!scope?.uid || item.uid === scope.uid) && (!scope?.channelId || item.channelId === scope.channelId);
    for (const socket of this.sockets()) if (matches(attachment(socket))) this.disconnect(socket, 4003, 'Server permissions changed. Rejoin if you still have access.');
    const tickets = await this.ctx.storage.get('tickets') || {};
    // Pending tickets cannot be promoted across revisions: a delayed
    // unrelated invalidation must never bless another user's stale access.
    for (const [key, ticket] of Object.entries(tickets)) if (revision > record.revision || matches(ticket)) delete tickets[key];
    await this.ctx.storage.put('tickets', tickets);
    record.revision = revision;
    await this.ctx.storage.put('control', record);
  }
  async advanceMuteRevision(record, revision = 0) {
    if (!Number.isSafeInteger(revision) || revision<0) fail(400,'invalid_revision','Invalid voice mute revision.');
    const previous=record.muteRevision || 0;
    if (revision<previous) fail(409,'voice_mute_changed','A server mute changed while renewing voice access.');
    if (revision===previous) return;
    // Mutes fence pending joins but do not evict members from an active call.
    await this.ctx.storage.put('tickets',{});
    record.muteRevision=revision;await this.ctx.storage.put('control',record);
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/connect' && request.method === 'GET') {
      try {
        // Consume once under the storage lock, then release it while reading
        // D1. Moderation notifications must not wait for external I/O. A final
        // locked revision check protects acceptance after the authorization read.
        const entry = await this.ctx.blockConcurrencyWhile(() => this.consumeTicket(url.searchParams.get('ticket'), request, Date.now()));
        await this.authorizeEntry(entry);
        return await this.ctx.blockConcurrencyWhile(() => this.acceptEntry(entry, Date.now()));
      } catch (error) { return jsonError(error); }
    }
    return this.ctx.blockConcurrencyWhile(async () => {
      try { return await this.handle(request); } catch (error) { return jsonError(error); }
    });
  }
  async handle(request) {
    const url = new URL(request.url), now = Date.now(); this.expireSockets(now);
    if (request.method !== 'POST') fail(404, 'not_found', 'Unknown signaling request.');
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'invalid_input', 'Invalid signaling request.');
    if (url.pathname === '/presence') {
      if (!Array.isArray(body.channelIds) || body.channelIds.length > 20) fail(400, 'invalid_input', 'Choose at most 20 voice channels.');
      const ids = [...new Set(body.channelIds.map(validateId))];
      return Response.json({ channels: ids.map(channelId => ({ channelId,
        participants: this.sockets(channelId).slice(0, VOICE_LIMITS.maxPeers).map(socket => publicPeer(attachment(socket))) })) });
    }
    if (url.pathname === '/ticket') {
      validateId(body.uid); validateId(body.channelId);
      if (!body.profile || typeof body.profile.displayName !== 'string' || !body.permissions || typeof body.permissions.speak !== 'boolean' || typeof body.permissions.share !== 'boolean' || typeof body.permissions.camera !== 'boolean' || body.protocolVersion !== VOICE_PROTOCOL || ![2, 6].includes(body.maxPeers)) fail(400, 'invalid_input', 'Invalid voice participant.');
      const record = await this.record(); await this.advanceRevision(record, body.authRevision); await this.advanceMuteRevision(record,body.muteRevision);
      if (record.day !== day(now)) { record.day = day(now); record.rates = {}; }
      if (!own(record.rates, body.uid) && Object.keys(record.rates).length >= 128) fail(429, 'voice_daily_limit', 'This server reached its daily voice joining limit. Try again after UTC midnight.', 60);
      const rate = own(record.rates, body.uid) ? record.rates[body.uid] : { minute: -1, count: 0, daily: 0, lastAt: 0 };
      const minute = Math.floor(now / 60000);
      if (rate.lastAt > now - 3000 || (rate.minute === minute && rate.count >= VOICE_LIMITS.ticketsPerMinute) || rate.daily >= VOICE_LIMITS.ticketsPerDay) fail(429, 'voice_join_limited', 'Please wait before rejoining voice. Voice has a limit of 10 joins per minute and 30 per server per UTC day.', rate.daily >= VOICE_LIMITS.ticketsPerDay ? Math.ceil(((day(now) + 1) * 86400000 - now) / 1000) : 3);
      if (this.sockets().some(socket => attachment(socket).uid === body.uid)) fail(409, 'voice_already_connected', 'You are already connected to voice in this server. Leave the other call first.');
      if (this.sockets(body.channelId).length >= body.maxPeers) fail(409, 'voice_room_full', `This voice room is full (${body.maxPeers} people).`);
      const tickets = await this.ctx.storage.get('tickets') || {};
      for (const [key, ticket] of Object.entries(tickets)) if (ticket.expiresAt <= now || ticket.uid === body.uid) delete tickets[key];
      if (Object.keys(tickets).length >= 128) fail(429, 'voice_busy', 'Voice has too many pending joins. Please wait a moment.', 30);
      const ticket = randomCode() + randomCode(), expiresAt = now + VOICE_LIMITS.ticketMs;
      tickets[ticket] = { ...body, expiresAt };
      Object.defineProperty(record.rates, body.uid, { value: { minute, count: rate.minute === minute ? rate.count + 1 : 1, daily: rate.daily + 1, lastAt: now }, writable: true, enumerable: true, configurable: true });
      await this.ctx.storage.put({ control: record, tickets });
      await this.scheduleAlarm();
      return Response.json({ ticket, expiresAt });
    }
    if (url.pathname === '/sessions') {
      const socket = this.sockets().find(socket => attachment(socket).uid === body.uid), data = socket && attachment(socket);
      return Response.json({session:data ? {channelId:data.channelId,connectionId:data.connectionId} : null});
    }
    if (url.pathname === '/mute') {
      const record = await this.record();
      await this.advanceRevision(record,body.authRevision);
      await this.advanceMuteRevision(record,body.muteRevision);
      const socket = this.sockets(body.channelId).find(socket => {const data=attachment(socket);return data.uid===body.uid && data.connectionId===body.connectionId;});
      if (socket && body.permissions) this.updatePermissions(socket,body.permissions);
      await this.scheduleAlarm(); return Response.json({ok:true});
    }
    if (url.pathname === '/renew') {
      const socket = this.sockets(body.channelId).find(socket => { const data = attachment(socket); return data.uid === body.uid && data.connectionId === body.connectionId; });
      if (!socket) fail(404, 'voice_session_missing', 'This voice session has ended. Rejoin the call.');
      const record = await this.record(); await this.advanceRevision(record, body.authRevision); await this.advanceMuteRevision(record,body.muteRevision);
      const data = attachment(socket);
      if (data.closed) fail(409, 'permissions_changed', 'Server permissions changed. Rejoin voice.');
      if (!equalPermissions(data.permissions, body.permissions)) {
        if (muteOnlyChange(data.permissions,body.permissions)) this.updatePermissions(socket,body.permissions);
        else {
          this.updatePermissions(socket,body.permissions);
          this.disconnect(socket,4003,'Your voice permissions changed. Rejoin the call.');
          fail(409,'permissions_changed','Your voice permissions changed. Rejoin the call.');
        }
      }
      this.updateBlocks(socket,body.blockedIds);
      const refreshed = attachment(socket); refreshed.expiresAt = Math.min(now + VOICE_LIMITS.leaseMs, refreshed.sessionEndsAt); persist(socket,refreshed);
      await this.scheduleAlarm();
      return Response.json({ permissions: refreshed.permissions, expiresAt: refreshed.expiresAt, sessionEndsAt: refreshed.sessionEndsAt });
    }
    if (url.pathname === '/invalidate') {
      const record = await this.record();
      // An older notification must still remove its target (two different
      // moderators may commit before either DO notification arrives), while
      // the monotonic revision barrier can never move backwards.
      if (!Number.isSafeInteger(body.authRevision) || body.authRevision < 0) fail(400, 'invalid_revision', 'Invalid authorization revision.');
      await this.advanceRevision(record, Math.max(body.authRevision, record.revision), { uid: body.uid, channelId: body.channelId });
      if(isQueueChannel(body.channelId)){
        // Keep the revocation fence until every already-issued ticket expires,
        // then remove this ephemeral match's application storage entirely.
        record.queueCleanupAt=record.queueCleanupAt||now+VOICE_LIMITS.ticketMs+1000;
        record.rates={};await this.ctx.storage.put('control',record);
      }
      await this.advanceMuteRevision(record,Math.max(body.muteRevision || 0,record.muteRevision || 0));
      await this.scheduleAlarm(); return Response.json({ ok: true });
    }
    if (url.pathname === '/disconnect') {
      for (const socket of this.sockets(body.channelId)) { const data = attachment(socket); if (data.uid === body.uid && (!body.connectionId || data.connectionId === body.connectionId)) this.disconnect(socket, 4003, 'Your voice access was removed.'); }
      await this.scheduleAlarm(); return Response.json({ ok: true });
    }
    fail(404, 'not_found', 'Unknown signaling request.');
  }
  async consumeTicket(ticket, request, now) {
    this.expireSockets(now);
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') fail(426, 'websocket_required', 'A WebSocket connection is required.');
    if (!TICKET_PATTERN.test(ticket || '')) fail(401, 'invalid_voice_ticket', 'This voice ticket is invalid or expired.');
    const tickets = await this.ctx.storage.get('tickets') || {}, entry = tickets[ticket];
    delete tickets[ticket]; await this.ctx.storage.put('tickets', tickets);
    const record = await this.record();
    if (!entry || entry.expiresAt <= now || entry.authRevision !== record.revision || (entry.muteRevision || 0)!==(record.muteRevision || 0)) fail(401, 'invalid_voice_ticket', 'This voice ticket is invalid or expired. Rejoin the call.');
    if (this.sockets().some(socket => attachment(socket).uid === entry.uid)) fail(409, 'voice_already_connected', 'You are already in a voice call in this server.');
    const peers = this.sockets(entry.channelId);
    if (peers.length >= entry.maxPeers) fail(409, 'voice_room_full', `This voice room is full (${entry.maxPeers} people).`);
    return entry;
  }
  async authorizeEntry(entry) {
    // Consuming a valid one-use ticket pays for one final authorization
    // read from the ticket route's D1 reservation. Invalid tickets never reach
    // D1. This closes the pending-ticket gap if a moderation notification
    // failed between issue and upgrade; ongoing signaling itself is DB-free.
    if (!this.env.DB) fail(503, 'voice_unavailable', 'Voice authorization is unavailable.');
    if(isQueueChannel(entry.channelId)){
      const access=await getQueueVoiceAuthorization(this.env,entry.uid,entry.channelId);
      if(access.authRevision!==entry.authRevision||!equalPermissions(access.permissions,entry.permissions))fail(409,'queue_match_ended','This Minecraft match ended.');
      entry.blockedIds=[];return;
    }
    const current = await channelAccess(this.env, entry.uid, entry.channelId);
    requireVoiceChannel(current);
    const account = await this.env.DB.prepare('SELECT disabled FROM users WHERE uid=?').bind(entry.uid).first();
    if (!account || account.disabled) fail(403, 'account_disabled', 'This GambCord account is disabled.');
    const fresh=await authorizationFor(this.env,entry.uid,current);
    if (fresh.authRevision !== entry.authRevision || fresh.muteRevision !== (entry.muteRevision || 0) || !equalPermissions(fresh.permissions,entry.permissions)) fail(409, 'permissions_changed', 'Server permissions changed. Please rejoin voice.');
    entry.blockedIds = await blockedIds(this.env,entry.uid,current);
  }
  async acceptEntry(entry, now) {
    this.expireSockets(now);
    const record = await this.record();
    if (entry.expiresAt <= now || entry.authRevision !== record.revision || (entry.muteRevision || 0)!==(record.muteRevision || 0)) fail(409, 'permissions_changed', 'Your voice ticket expired or permissions changed. Rejoin the call.');
    if (this.sockets().some(socket => attachment(socket).uid === entry.uid)) fail(409, 'voice_already_connected', 'You are already in a voice call in this server.');
    const peers = this.sockets(entry.channelId);
    if (peers.length >= entry.maxPeers) fail(409, 'voice_room_full', `This voice room is full (${entry.maxPeers} people).`);
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    const data = { uid: entry.uid, protocolVersion: VOICE_PROTOCOL, profile: entry.profile, permissions: entry.permissions, blockedPeerIds: peers.filter(socket => (entry.blockedIds || []).includes(attachment(socket).uid)).map(socket => attachment(socket).uid), channelId: entry.channelId, connectionId: randomId(),
      expiresAt: now + VOICE_LIMITS.leaseMs, sessionEndsAt: now + VOICE_LIMITS.sessionMs, muted: true, deafened: false, sharing: false, cameraOn: false,
      minute: -1, minuteCount: 0, burst: -1, burstCount: 0, closed: false };
    // Bios and banners never enter hibernation attachments.
    data.profile = compactProfile(data.profile, data.uid);
    if (encoder.encode(JSON.stringify(data)).length > 1900) data.profile.avatarUrl='';
    if (encoder.encode(JSON.stringify(data)).length > 2048) fail(400,'voice_profile_too_large','Your profile is too large for a voice session.');
    this.ctx.acceptWebSocket(server, [entry.channelId]); persist(server,data);
    send(server, { type: 'welcome', selfId: data.uid, connectionId: data.connectionId, peers: peers.filter(peer => canConnect(data,attachment(peer))).map(peer => publicPeer(attachment(peer))), protocolVersion: VOICE_PROTOCOL,
      permissions: data.permissions, maxPeers: entry.maxPeers, expiresAt: data.expiresAt, sessionEndsAt: data.sessionEndsAt });
    for (const peer of peers) {
      const target = attachment(peer);
      if (data.blockedPeerIds.includes(target.uid)) { target.blockedPeerIds = [...new Set([...(target.blockedPeerIds || []),data.uid])]; persist(peer,target); }
      else if (canConnect(data,target)) send(peer,{ type: 'peer-joined', peer: publicPeer(data) });
    }
    await this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(socket, packet) {
    const data = attachment(socket), now = Date.now(); if (!data || data.closed) return;
    if (data.protocolVersion !== VOICE_PROTOCOL) { this.disconnect(socket,4003,'GambCord voice was updated. Refresh the page and rejoin.'); return; }
    if (data.expiresAt <= now || data.sessionEndsAt <= now) { this.disconnect(socket, 4000, 'Voice access expired. Rejoin the call.'); await this.scheduleAlarm(); return; }
    if (typeof packet !== 'string' || encoder.encode(packet).length > VOICE_LIMITS.packetBytes) { this.disconnect(socket, 4008, 'Voice signaling payload is too large.'); return; }
    const minute = Math.floor(now / 60000), burst = Math.floor(now / 10000);
    data.minuteCount = data.minute === minute ? data.minuteCount + 1 : 1; data.minute = minute;
    data.burstCount = data.burst === burst ? data.burstCount + 1 : 1; data.burst = burst;
    persist(socket,data);
    if (data.minuteCount > VOICE_LIMITS.messagesPerMinute || data.burstCount > VOICE_LIMITS.messagesPerTenSeconds) { this.disconnect(socket, 4008, 'Voice signaling rate limit reached. Rejoin later.'); return; }
    let message;
    try { message = JSON.parse(packet); } catch { this.disconnect(socket, 4008, 'Invalid voice signal.'); return; }
    try {
      if (!message || typeof message !== 'object' || Array.isArray(message)) fail(400, 'invalid_signal', 'Invalid voice signal.');
      if (message.type === 'ping') { send(socket, { type: 'pong' }); return; }
      if (message.type === 'state') {
        if (['muted', 'deafened', 'sharing','cameraOn'].some(key => typeof message[key] !== 'boolean')) fail(400, 'invalid_signal', 'Invalid voice state.');
        if (data.permissions.serverMuted && !message.muted) { send(socket,{type:'error',code:'voice_server_muted',message:'A moderator has server-muted you. Outgoing audio is disabled.'}); message.muted = true; }
        if ((!message.muted && !data.permissions.speak) || (message.sharing && !data.permissions.share) || (message.cameraOn && !data.permissions.camera)) fail(403, 'voice_permission_denied', 'You do not have permission to publish that media.');
        data.muted = message.muted; data.deafened = message.deafened; data.sharing = message.sharing; data.cameraOn = message.cameraOn; persist(socket,data);
        this.broadcast(data.channelId, { type: 'peer-state', peerId: data.uid, muted: data.muted, deafened: data.deafened, sharing: data.sharing, cameraOn: data.cameraOn, permissions: data.permissions }, socket);
        return;
      }
      if (message.type !== 'signal') fail(400, 'invalid_signal', 'Unsupported voice signal.');
      const signal = validateVoiceSignal(message, data.permissions);
      const target = this.sockets(data.channelId).find(peer => attachment(peer).uid === signal.to && peer !== socket);
      if (!target) fail(404, 'voice_peer_missing', 'That participant has left the call.');
      const targetData = attachment(target);
      if (!canConnect(data,targetData)) fail(404,'voice_peer_blocked','This peer connection is blocked.');
      if (targetData.expiresAt <= now) { this.disconnect(target, 4000, 'Voice access expired. Rejoin the call.'); fail(404, 'voice_peer_missing', 'That participant has left the call.'); }
      delete signal.to; send(target, { ...signal, from: data.uid });
    } catch (error) {
      send(socket, { type: 'error', code: error.code || 'invalid_signal', message: error.message || 'Invalid voice signal.',
        ...(error.code === 'voice_server_muted' && message?.negotiationId ? {peerId:message.to,negotiationId:message.negotiationId,descriptionType:message.description?.type} : {}) });
      if (error.status !== 404 && error.code !== 'voice_server_muted') this.disconnect(socket, error.status === 403 ? 4003 : 4008, error.message || 'Invalid voice signal.');
    }
  }
  async webSocketClose(socket) {
    const data = attachment(socket); if (data && !data.closed) { data.closed = true; persist(socket,data); this.broadcast(data.channelId, { type: 'peer-left', peerId: data.uid }, socket); }
    // The close handshake is explicit for hibernating server sockets.
    try { socket.close(1000, 'Disconnected'); } catch {}
    await this.scheduleAlarm();
  }
  async webSocketError(socket) { this.disconnect(socket, 4000, 'Voice signaling disconnected. Rejoin the call.'); await this.scheduleAlarm(); }
  async alarm() {
    this.expireSockets(); const now = Date.now(), tickets = await this.ctx.storage.get('tickets') || {};
    for (const [key, ticket] of Object.entries(tickets)) if (ticket.expiresAt <= now) delete tickets[key];
    const control=await this.ctx.storage.get('control');
    if(control?.queueCleanupAt<=now&&!this.sockets().length&&!Object.keys(tickets).length){await this.ctx.storage.deleteAll();await this.ctx.storage.deleteAlarm();return;}
    await this.ctx.storage.put('tickets', tickets); await this.scheduleAlarm();
  }
}
