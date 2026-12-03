import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/src/index.js';
import { GambCordVoiceRoom, VOICE_LIMITS, validateVoiceSignal, withVoiceInvalidation } from '../backend/src/voice.js';
import { environment, mockGoogle, call, setupTwoMembers as setupTextMembers, origin, token } from './fixtures.mjs';

// An actual SQLite D1 adapter backs authenticated API checks. These small runtime
// fakes model DO storage/hibernation/WebSocket protocol, not browser media. The
// Worker is also bundled by Wrangler; two-browser media QA remains a setup step.
const NativeResponse = globalThis.Response, nativeNow = Date.now;
class UpgradeResponse extends NativeResponse {
  constructor(body, init) {
    if (init?.status === 101) return { status: 101, ok: true, headers: new Headers(), webSocket: init.webSocket, json: async () => null };
    super(body, init);
  }
}
class Socket {
  constructor() { this.sent = []; this.data = null; this.readyState = 1; this.closed = null; }
  serializeAttachment(data) { assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 2048, 'GambCord attachment exceeds 2KiB'); this.data = structuredClone(data); }
  deserializeAttachment() { return structuredClone(this.data); }
  send(value) { if (this.closed) throw new Error('Closed'); this.sent.push(JSON.parse(value)); }
  close(code, reason) { this.closed = { code, reason }; this.readyState = 3; }
}
class Pair { constructor() { this[0] = new Socket(); this[1] = new Socket(); } }
class Context {
  constructor() {
    this.values = new Map(); this.sockets = []; this.alarmAt = null; this.tail = Promise.resolve();
    this.storage = {
      get: async key => structuredClone(this.values.get(key)),
      put: async (key, value) => { if (typeof key === 'object') for (const [name, item] of Object.entries(key)) this.values.set(name, structuredClone(item)); else this.values.set(key, structuredClone(value)); },
      deleteAlarm: async () => { this.alarmAt = null; }, setAlarm: async value => { this.alarmAt = value; }
    };
  }
  blockConcurrencyWhile(callback) { const promise = this.tail.then(callback); this.tail = promise.catch(() => {}); return promise; }
  getWebSockets() { return this.sockets; }
  acceptWebSocket(socket) { this.sockets.push(socket); }
}
class Rooms {
  constructor() { this.records = new Map(); this.failInvalidate = false; }
  idFromName(name) { return name; }
  get(name) {
    if (!this.records.has(name)) { const ctx = new Context(); this.records.set(name, { ctx, room: new GambCordVoiceRoom(ctx, this.env) }); }
    return { fetch: request => this.failInvalidate && new URL(request.url).pathname === '/invalidate' ? NativeResponse.json({ error: { code: 'voice_unavailable' } }, { status: 503 }) : this.records.get(name).room.fetch(request) };
  }
  record(name) { this.get(name); return this.records.get(name); }
  hibernate(name) { const item = this.record(name); item.room = new GambCordVoiceRoom(item.ctx, this.env); }
}
let env, google, rooms, now;
beforeEach(() => {
  now = nativeNow(); Date.now = () => now;
  globalThis.Response = UpgradeResponse; globalThis.WebSocketPair = Pair;
  rooms = new Rooms(); env = environment({ VOICE_ROOMS: rooms }); rooms.env = env; google = mockGoogle();
});
afterEach(() => { google.restore(); env.DB.close(); Date.now = nativeNow; globalThis.Response = NativeResponse; delete globalThis.WebSocketPair; });
const ok = result => { assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; };
const post = (path, body = {}, uid = 'alice', extras = {}) => call(worker, env, path, { method: 'POST', body, uid, ...extras });
const issue = (channelId, uid = 'alice') => post(`/v1/channels/${channelId}/voice-ticket`, {protocolVersion:4}, uid);
async function setupTwoMembers(worker, env) {
  const result = await setupTextMembers(worker,env);
  const voice = ok(await post(`/v1/servers/${result.server.id}/channels`,{name:'voice-lounge',kind:'voice'})).channel;
  return {...result,textChannel:result.channel,channel:voice};
}
const internal = async (key, path, body) => { const response = await rooms.get(key).fetch(new Request(`https://voice.internal${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })); return { status: response.status, data: await response.json() }; };
async function upgrade(ticket, customOrigin = origin, urlOverride) {
  const url = new URL(urlOverride || ticket.wsUrl); url.searchParams.set('ticket', ticket.ticket); url.protocol = 'https:';
  return worker.fetch(new Request(url.href, { headers: { Upgrade: 'websocket', ...(customOrigin == null ? {} : { Origin: customOrigin }) } }), env);
}
async function join(channelId, uid = 'alice') {
  const ticket = ok(await issue(channelId, uid)); const response = await upgrade(ticket); assert.equal(response.status, 101, response.status === 101 ? '' : JSON.stringify(await response.json()));
  const key = new URL(ticket.wsUrl).pathname.split('/').at(-1), item = rooms.record(key);
  const socket = item.ctx.sockets.find(socket => socket.data.uid === uid && !socket.data.closed);
  return { ...item, socket, ticket, key, welcome: socket.sent.find(message => message.type === 'welcome') };
}
const sdp = (mic = 'sendrecv', screen = 'sendrecv', screenAudio = 'sendrecv', camera = 'recvonly') => `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=${mic}\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=${screen}\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=${screenAudio}\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=${camera}\r\n`;
const signal = (to, value = sdp()) => ({ type: 'signal', to, description: { type: 'offer', sdp: value } });
const send = (call, value) => call.room.webSocketMessage(call.socket, typeof value === 'string' ? value : JSON.stringify(value));
async function override(channel, deny) {
  const row = await env.DB.prepare('SELECT id FROM server_roles WHERE server_id=? AND is_everyone=1').bind(channel.serverId).first();
  return call(worker, env, `/v1/channels/${channel.id}/permissions`, { method: 'PUT', body: { overrides: [{ roleId: row.id, allow: [], deny }] } });
}

test('voice tickets require verified Firebase accounts and configured signaling; no Firebase media traffic', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  assert.equal((await post(`/v1/channels/${channel.id}/voice-ticket`, {}, 'alice', { noAuth: true })).status, 401);
  assert.equal((await post(`/v1/channels/${channel.id}/voice-ticket`, {}, 'alice', { bearer: await token('alice', { email_verified: false }) })).status, 403);
  const data = ok(await issue(channel.id));
  assert.match(data.ticket, /^[A-Za-z0-9_-]{44}$/); assert.match(data.wsUrl, /^wss:/); assert.equal(new URL(data.wsUrl).search, '');
  assert.deepEqual(data.permissions, { speak: true, share: true, camera:true, serverMuted:false }); assert.equal(data.renewAfterMs, 45000); assert.equal(data.maxPeers, 6);
  assert.equal(data.relayAvailable, false); assert.deepEqual(data.iceServers, [{ urls: 'stun:stun.cloudflare.com:3478' }]);
  assert.equal(google.firestoreCalls().length, 0);
  const reservation = await env.DB.prepare("SELECT reads,writes FROM daily_usage WHERE scope='app'").first(); assert.ok(reservation.reads >= 1800);
  env.VOICE_ENABLED = 'false'; assert.equal((await issue(channel.id, 'bob')).status, 503);
});

test('voice only admits channel members and read-only permissions support listening', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  await call(worker, env, '/v1/bootstrap', { uid: 'outsider' });
  assert.equal((await issue(channel.id, 'outsider')).status, 403);
  ok(await override(channel, ['sendMessages']));
  const bob = await join(channel.id, 'bob'); assert.deepEqual(bob.welcome.permissions, { speak: false, share: false, camera:false, serverMuted:false });
  await send(bob, { type: 'state', cameraOn:false, muted: false, deafened: false, sharing: false }); assert.equal(bob.socket.closed.code, 4003);
  now += 4000; ok(await override(channel, ['viewChannel'])); assert.equal((await issue(channel.id, 'bob')).status, 403);
});

test('WebSocket upgrades require allowed Origin and one-use tickets that expire in 30 seconds', async () => {
  const { channel } = await setupTwoMembers(worker, env), ticket = ok(await issue(channel.id));
  assert.equal((await upgrade(ticket, 'https://evil.invalid')).status, 403);
  assert.equal((await upgrade(ticket, null)).status, 403);
  assert.equal((await upgrade(ticket)).status, 101); assert.equal((await upgrade(ticket)).status, 401);
  const expired = ok(await issue(channel.id, 'bob')); now += 30001; assert.equal((await upgrade(expired)).status, 401);
});

test('same ticket cannot be redeemed by concurrent WebSocket upgrades', async () => {
  const { channel } = await setupTwoMembers(worker, env), ticket = ok(await issue(channel.id));
  const result = await Promise.all([upgrade(ticket), upgrade(ticket)]);
  assert.deepEqual(result.map(item => item.status).sort(), [101, 401]);
});

test('welcome and peer events expose authoritative profiles/permissions and persist through hibernation', async () => {
  const { channel } = await setupTwoMembers(worker, env), alice = await join(channel.id), bob = await join(channel.id, 'bob');
  assert.equal(bob.welcome.peers.length, 1); assert.equal(bob.welcome.peers[0].id, 'alice');
  assert.deepEqual(bob.welcome.peers[0].permissions, { speak: true, share: true, camera:true, serverMuted:false }); assert.equal(bob.welcome.peers[0].profile.uid, 'alice');
  assert.ok(alice.socket.sent.some(message => message.type === 'peer-joined' && message.peer.id === 'bob'));
  rooms.hibernate(alice.key); alice.room = rooms.record(alice.key).room;
  await send(alice, { ...signal('bob'), from: 'forged' });
  const received = bob.socket.sent.at(-1); assert.equal(received.type, 'signal'); assert.equal(received.from, 'alice'); assert.equal(received.to, undefined);
  now += 45000;
  const renewal = ok(await post(`/v1/channels/${channel.id}/voice-lease`, { connectionId: alice.welcome.connectionId,protocolVersion:4 }));
  assert.equal(renewal.expiresAt, now + 90000); assert.equal(renewal.sessionEndsAt, alice.welcome.sessionEndsAt);
  assert.equal(google.firestoreCalls().length, 0);
});

test('signaling cannot cross channel boundaries or target absent peers', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  const other = ok(await post(`/v1/servers/${server.id}/channels`, { name: 'other-room',kind:'voice' })).channel;
  const alice = await join(channel.id), bob = await join(other.id, 'bob');
  assert.equal(bob.welcome.peers.length, 0); await send(alice, signal('bob'));
  assert.equal(alice.socket.sent.at(-1).code, 'voice_peer_missing'); assert.equal(bob.socket.sent.some(item => item.type === 'signal'), false);
  assert.equal(alice.socket.closed, null);
});

test('rooms cap at six people and a UID cannot open a second voice session in a server', async () => {
  const { server, channel, invite } = await setupTwoMembers(worker, env);
  for (let i = 2; i < 7; i++) { await call(worker, env, '/v1/bootstrap', { uid: `guest${i}` }); ok(await post('/v1/invites/join', { code: invite }, `guest${i}`)); }
  await join(channel.id); await join(channel.id, 'bob');
  for (let i = 2; i < 6; i++) await join(channel.id, `guest${i}`);
  assert.equal((await issue(channel.id, 'guest6')).data.error.code, 'voice_room_full');
  now += 4000; assert.equal((await issue(channel.id)).data.error.code, 'voice_already_connected');
  assert.equal(rooms.record(`s.${server.id}`).room.sockets(channel.id).length, 6);
});

test('DM rooms use their own two-person signaling scope', async () => {
  const { bob } = await setupTwoMembers(worker, env);
  const dm = ok(await post('/v1/dms', { handle: bob.handle })).channel;
  const first = await join(dm.id); const second = await join(dm.id, 'bob');
  assert.match(first.key, /^d\./); assert.equal(first.welcome.maxPeers, 2); assert.equal(second.welcome.peers[0].id, 'alice');
});

test('server voice presence shows current people before joining without issuing a ticket or reading Firestore', async () => {
  const {server,channel}=await setupTwoMembers(worker,env), alice=await join(channel.id);
  const beforeGoogle=google.firestoreCalls().length;
  const beforeTickets=structuredClone(await alice.ctx.storage.get('tickets'));
  const beforeRates=structuredClone((await alice.ctx.storage.get('control')).rates);
  rooms.hibernate(alice.key);
  const presence=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'}));
  assert.equal(presence.serverId,server.id); assert.equal(presence.pollAfterMs,30000);
  assert.deepEqual(presence.channels.map(item=>item.channelId),[channel.id]);
  assert.equal(presence.channels[0].participants[0].id,'alice');
  assert.equal(presence.channels[0].participants[0].profile.handle,alice.welcome.peers[0]?.profile.handle || alice.socket.data.profile.handle);
  assert.equal(presence.channels[0].participants[0].muted,true);
  assert.equal(presence.channels[0].participants[0].connectionId,undefined);
  assert.deepEqual(await alice.ctx.storage.get('tickets'),beforeTickets);
  assert.deepEqual((await alice.ctx.storage.get('control')).rates,beforeRates);
  assert.equal(google.firestoreCalls().length,beforeGoogle);
  assert.equal(alice.ctx.sockets.filter(socket=>!socket.data.closed).length,1);
});

test('voice presence includes empty rooms and cannot reveal hidden channels or another server', async () => {
  const {server,channel}=await setupTwoMembers(worker,env);
  const hidden=ok(await post(`/v1/servers/${server.id}/channels`,{name:'private-voice',kind:'voice'})).channel;
  ok(await override(hidden,['viewChannel']));
  await join(hidden.id);
  const presence=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'}));
  assert.deepEqual(presence.channels,[{channelId:channel.id,participants:[]}]);
  const denied=await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'outsider'});
  assert.equal(denied.status,403); assert.equal(denied.data.error.code,'not_a_member');
  const visible=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`));
  assert.equal(visible.channels.find(item=>item.channelId===hidden.id).participants[0].id,'alice');
});

test('voice presence removes expired sessions without requiring the viewer to join', async () => {
  const {server,channel}=await setupTwoMembers(worker,env), alice=await join(channel.id);
  now+=VOICE_LIMITS.leaseMs+1;
  const presence=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'}));
  assert.deepEqual(presence.channels,[{channelId:channel.id,participants:[]}]);
  assert.equal(alice.socket.closed.code,4000);
});

test('voice presence respects current blocks in either direction', async () => {
  const {server,channel}=await setupTwoMembers(worker,env); await join(channel.id);
  ok(await post('/v1/blocks',{userId:'bob'}));
  const presence=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'}));
  assert.deepEqual(presence.channels[0].participants,[]);
  ok(await call(worker,env,'/v1/blocks/bob',{method:'DELETE'}));
  ok(await post('/v1/blocks',{userId:'alice'},'bob'));
  const reverse=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'}));
  assert.deepEqual(reverse.channels[0].participants,[]);
});

test('voice presence filters a kicked member even when the signaling invalidation failed', async () => {
  const {server,channel}=await setupTwoMembers(worker,env), bob=await join(channel.id,'bob');
  rooms.failInvalidate=true;
  ok(await post(`/v1/servers/${server.id}/members/bob/moderate`,{action:'kick'}));
  assert.equal(bob.socket.closed,null);
  const presence=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`));
  assert.deepEqual(presence.channels[0].participants,[]);
  assert.equal((await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'})).status,403);
});

test('an incoming block committed while presence is loading removes the peer before the response', async () => {
  const {server,channel}=await setupTwoMembers(worker,env), alice=await join(channel.id);
  const original=alice.room.fetch.bind(alice.room);
  alice.room.fetch=async request=>{
    const response=await original(request);
    if(new URL(request.url).pathname==='/presence') await env.DB.prepare('INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)').bind('alice','bob',Date.now()).run();
    return response;
  };
  const presence=ok(await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'}));
  assert.deepEqual(presence.channels[0].participants,[]);
  assert.equal(alice.socket.closed,null,'privacy comes from canonical data even before the voice room is notified');
});

test('a concurrent viewer permission change fences a presence response', async () => {
  const {server,channel}=await setupTwoMembers(worker,env), alice=await join(channel.id);
  const original=alice.room.fetch.bind(alice.room);
  alice.room.fetch=async request=>{
    const response=await original(request);
    if(new URL(request.url).pathname==='/presence') await env.DB.prepare('DELETE FROM memberships WHERE server_id=? AND user_id=?').bind(server.id,'bob').run();
    return response;
  };
  const denied=await call(worker,env,`/v1/servers/${server.id}/voice-presence`,{uid:'bob'});
  assert.equal(denied.status,409); assert.equal(denied.data.error.code,'permissions_changed');
  assert.equal(denied.data.channels,undefined);
});

test('internal presence reads are bounded and public URLs cannot access internal room operations', async () => {
  const {server,channel}=await setupTwoMembers(worker,env);
  assert.equal((await internal(`s.${server.id}`,'/presence',{channelIds:Array.from({length:21},(_,i)=>`room${i}`)})).status,400);
  assert.equal((await internal(`s.${server.id}`,'/presence',{channelIds:['../private']})).status,400);
  const data=ok(await internal(`s.${server.id}`,'/presence',{channelIds:[channel.id,channel.id]}));
  assert.deepEqual(data.channels,[{channelId:channel.id,participants:[]}]);
  assert.equal((await call(worker,env,`/v1/voice/s.${server.id}/presence`)).status,404);
});

test('ban immediately closes the target voice session, wipes its ticket and preserves other members', async () => {
  const { server, channel } = await setupTwoMembers(worker, env), alice = await join(channel.id), bob = await join(channel.id, 'bob');
  ok(await post(`/v1/servers/${server.id}/members/bob/moderate`, { action: 'ban', reason: 'Voice test' }));
  assert.equal(bob.socket.closed.code, 4003); assert.equal(alice.socket.closed, null);
  assert.ok(alice.socket.sent.some(message => message.type === 'peer-left' && message.peerId === 'bob'));
  assert.equal((await issue(channel.id, 'bob')).status, 403);
  assert.equal((await post(`/v1/channels/${channel.id}/voice-lease`, { connectionId: bob.welcome.connectionId,protocolVersion:4 }, 'bob')).status, 403);
});

test('timeouts reject joining, and scope permission changes close only affected channel calls', async () => {
  const { server, channel } = await setupTwoMembers(worker, env);
  const other = ok(await post(`/v1/servers/${server.id}/channels`, { name: 'other-room',kind:'voice' })).channel;
  const alice = await join(other.id), bob = await join(channel.id, 'bob');
  ok(await override(channel, ['embedLinks'])); assert.equal(bob.socket.closed.code, 4003); assert.equal(alice.socket.closed, null);
  ok(await post(`/v1/servers/${server.id}/members/bob/moderate`, { action: 'timeout', durationMinutes: 1 }));
  assert.equal((await issue(channel.id, 'bob')).data.error.code, 'member_timed_out');
});

test('authorization revision barrier rejects stale issuance after moderation and invalidates pending tickets', async () => {
  const { server, channel } = await setupTwoMembers(worker, env), ticket = ok(await issue(channel.id, 'bob'));
  const { ctx } = rooms.record(`s.${server.id}`), stale = structuredClone((await ctx.storage.get('tickets'))[ticket.ticket]);
  ok(await post(`/v1/servers/${server.id}/members/bob/moderate`, { action: 'kick' }));
  assert.equal((await upgrade(ticket)).status, 401);
  const rejected = await internal(`s.${server.id}`, '/ticket', stale); assert.equal(rejected.status, 409); assert.equal(rejected.data.error.code, 'permissions_changed');
});

test('out-of-order revocations still remove their targets without moving revision backwards', async () => {
  const { server, channel } = await setupTwoMembers(worker, env), alice = await join(channel.id), bob = await join(channel.id, 'bob');
  const key = `s.${server.id}`, prior = (await alice.ctx.storage.get('control')).revision;
  ok(await internal(key, '/invalidate', { authRevision: prior + 2, uid: 'bob' }));
  ok(await internal(key, '/invalidate', { authRevision: prior + 1, uid: 'alice' }));
  assert.equal(alice.socket.closed.code, 4003); assert.equal(bob.socket.closed.code, 4003); assert.equal((await alice.ctx.storage.get('control')).revision, prior + 2);
});

test('expired leases and the 55 minute session bound disconnect via hibernating alarms', async () => {
  const { channel } = await setupTwoMembers(worker, env), alice = await join(channel.id), bob = await join(channel.id, 'bob');
  now += 90001; await alice.room.alarm(); assert.equal(alice.socket.closed.code, 4000); assert.equal(bob.socket.closed.code, 4000);
  const rejoined = await join(channel.id); const state = rejoined.socket.deserializeAttachment();
  state.expiresAt = state.sessionEndsAt + 60000; rejoined.socket.serializeAttachment(state); now = state.sessionEndsAt + 1;
  await rejoined.room.alarm(); assert.equal(rejoined.socket.closed.code, 4000); assert.match(rejoined.socket.closed.reason, /55 minute/);
});

test('failed revocation notification reports a saved change and leases fail closed', async () => {
  const { server, channel } = await setupTwoMembers(worker, env), bob = await join(channel.id, 'bob'); rooms.failInvalidate = true;
  const result = ok(await post(`/v1/servers/${server.id}/members/bob/moderate`, { action: 'ban' }));
  assert.match(result.voiceWarning, /saved.*90 seconds/); assert.equal(bob.socket.closed, null);
  assert.equal((await issue(channel.id, 'bob')).status, 403);
  now += 90001; await bob.room.alarm(); assert.equal(bob.socket.closed.code, 4000);
});

test('SDP validates fixed media slots and rejects unauthorized sending including port-zero BUNDLE tricks', () => {
  const listen = { speak: false, share: false, camera:false, serverMuted:false }, speak = { speak: true, share: false, camera:false, serverMuted:false };
  assert.doesNotThrow(() => validateVoiceSignal(signal('bob', sdp('recvonly', 'recvonly', 'recvonly')), listen));
  assert.doesNotThrow(() => validateVoiceSignal(signal('bob', sdp('sendrecv', 'recvonly', 'recvonly')), speak));
  assert.throws(() => validateVoiceSignal(signal('bob'), listen), /listening only/);
  assert.throws(() => validateVoiceSignal(signal('bob', sdp('recvonly', 'sendrecv', 'recvonly')), listen), /share your screen/);
  assert.throws(() => validateVoiceSignal(signal('bob', sdp('sendrecv', 'recvonly', 'sendonly')), speak), /share your screen/);
  assert.throws(() => validateVoiceSignal(signal('bob', sdp().replace('m=audio 9', 'm=audio 0')), listen), /listening only/);
  assert.throws(() => validateVoiceSignal(signal('bob', sdp() + 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'), { speak: true, share: true, camera:true, serverMuted:false }), /microphone/);
  assert.throws(() => validateVoiceSignal(signal('bob', sdp().replace('a=sendrecv', 'a=sendrecv\r\na=recvonly')), { speak: true, share: true, camera:true, serverMuted:false }), /Duplicate/);
});

test('ICE packets, WebSocket size and per-session burst are bounded', async () => {
  assert.throws(() => validateVoiceSignal({ type: 'signal', to: 'bob', candidates: Array(17).fill({ candidate: 'candidate:test' }) }, { speak: true, share: true, camera:true, serverMuted:false }), /16/);
  assert.throws(() => validateVoiceSignal({ type: 'signal', to: 'bob', candidates: [{ candidate: 'candidate:test\r\nforged' }] }, { speak: true, share: true, camera:true, serverMuted:false }), /Invalid ICE/);
  const { channel } = await setupTwoMembers(worker, env), alice = await join(channel.id);
  await send(alice, 'x'.repeat(VOICE_LIMITS.packetBytes + 1)); assert.equal(alice.socket.closed.code, 4008);
  now += 4000; const bob = await join(channel.id, 'bob');
  for (let i = 0; i < 41; i++) await send(bob, { type: 'ping' });
  assert.equal(bob.socket.closed.code, 4008);
});

test('join rate counters survive hibernation and special Firebase UIDs cannot alter counter prototypes', async () => {
  const { channel, invite } = await setupTwoMembers(worker, env); ok(await issue(channel.id));
  const key = `s.${channel.serverId}`; rooms.hibernate(key);
  assert.equal((await issue(channel.id)).status, 429); now += 4000; assert.equal((await issue(channel.id)).status, 200);
  await call(worker, env, '/v1/bootstrap', { uid: '__proto__' }); ok(await post('/v1/invites/join', { code: invite }, '__proto__'));
  ok(await issue(channel.id, '__proto__'));
  const rates = (await rooms.record(key).ctx.storage.get('control')).rates;
  assert.equal(Object.hasOwn(rates, '__proto__'), true); assert.equal(rates.__proto__.daily, 1); assert.equal(Object.getPrototypeOf(rates), Object.prototype);
});

test('TURN credentials are generated server-side with a bounded TTL and no long-term token disclosure', async () => {
  const { channel } = await setupTwoMembers(worker, env); env.TURN_KEY_ID = 'test-key'; env.TURN_API_TOKEN = 'private-long-term-token';
  const previousFetch = globalThis.fetch; let requestSeen;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://rtc.live.cloudflare.com/')) { requestSeen = { url, init }; return NativeResponse.json({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turns:turn.cloudflare.com:443?transport=tcp', 'turn:turn.cloudflare.com:53?transport=udp'], username: 'temporary-user', credential: 'temporary-password' }] }); }
    return previousFetch(url, init);
  };
  const data = ok(await issue(channel.id));
  assert.equal(data.relayAvailable, true); assert.equal(JSON.parse(requestSeen.init.body).ttl, 3600);
  assert.match(requestSeen.url, /credentials\/generate-ice-servers$/); assert.equal(requestSeen.init.headers.authorization, 'Bearer private-long-term-token');
  assert.equal(JSON.stringify(data).includes('private-long-term-token'), false); assert.equal(JSON.stringify(data).includes(':53'), false);
});

test('revocation helpers preserve committed mutations when signaling is unavailable', async () => {
  const { server } = await setupTwoMembers(worker, env); rooms.failInvalidate = true; let committed = false;
  const result = await withVoiceInvalidation(env, server.id, async () => { committed = true; return { ok: true }; }, { uid: 'bob' });
  assert.equal(committed, true); assert.equal(result.ok, true); assert.match(result.voiceWarning, /90 seconds/);
});


test('unrelated revision notifications never promote stale pending tickets', async () => {
  const { server, channel } = await setupTwoMembers(worker, env), ticket = ok(await issue(channel.id, 'bob'));
  const key = `s.${server.id}`, { ctx } = rooms.record(key), revision = (await ctx.storage.get('control')).revision;
  ok(await internal(key, '/invalidate', { authRevision: revision + 2, uid: 'alice' }));
  assert.equal(Object.hasOwn(await ctx.storage.get('tickets'), ticket.ticket), false);
  assert.equal((await upgrade(ticket)).status, 401);
});

test('ticket consumption rechecks D1 after a failed ban notification, before sending any peers', async () => {
  const { server, channel } = await setupTwoMembers(worker, env), ticket = ok(await issue(channel.id, 'bob'));
  rooms.failInvalidate = true;
  const result = ok(await post(`/v1/servers/${server.id}/members/bob/moderate`, { action: 'ban' }));
  assert.ok(result.voiceWarning);
  const response = await upgrade(ticket); assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'server_banned');
  assert.equal(rooms.record(`s.${server.id}`).ctx.sockets.length, 0);
});

test('moderation can invalidate while ticket redemption waits for its final authorization read', async () => {
  const { server, channel } = await setupTwoMembers(worker, env), ticket = ok(await issue(channel.id, 'bob'));
  let unblock, began;
  const waiting = new Promise(resolve => { began = resolve; }), gate = new Promise(resolve => { unblock = resolve; });
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql !== 'SELECT disabled FROM users WHERE uid=?') return statement;
    const originalBind = statement.bind.bind(statement);
    statement.bind = (...args) => {
      const bound = originalBind(...args), originalFirst = bound.first.bind(bound);
      bound.first = async (...params) => { const value = await originalFirst(...params); began(); await gate; return value; };
      return bound;
    };
    return statement;
  };
  const pending = upgrade(ticket); await waiting;
  ok(await post(`/v1/servers/${server.id}/members/bob/moderate`, { action: 'kick' }));
  unblock(); const response = await pending;
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'permissions_changed');
  assert.equal(rooms.record(`s.${server.id}`).ctx.sockets.length, 0);
});

test('forged or spent upgrade tickets never trigger D1 authorization reads', async () => {
  const { channel } = await setupTwoMembers(worker, env), ticket = ok(await issue(channel.id));
  assert.equal((await upgrade(ticket)).status, 101);
  let reads = 0; const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => { reads++; return originalPrepare(sql); };
  assert.equal((await upgrade(ticket)).status, 401);
  assert.equal((await upgrade({ ...ticket, ticket: 'a'.repeat(44) })).status, 401);
  assert.equal((await upgrade({ ...ticket, ticket: 'invalid' })).status, 401);
  assert.equal((await upgrade(ticket, 'https://wrong-origin.invalid')).status, 403);
  assert.equal(reads, 0);
});


test('voice attachment stays below our 2KiB budget even with a long custom profile image URL', async () => {
  const { channel } = await setupTwoMembers(worker, env);
  await env.DB.prepare("INSERT INTO user_profiles(uid,bio,avatar_url,banner_url,effect,updated_at) VALUES(?,?,?,?,?,1) ON CONFLICT(uid) DO UPDATE SET bio=excluded.bio,avatar_url=excluded.avatar_url,banner_url=excluded.banner_url").bind('alice', 'Bio'.repeat(100), 'https://images.example.com/avatar.png?q=' + 'x'.repeat(1700), 'https://images.example.com/banner.png?q=' + 'x'.repeat(1700), 'orbit').run();
  const alice = await join(channel.id);
  const data = alice.socket.deserializeAttachment();
  assert.ok(Buffer.byteLength(JSON.stringify(data)) < 1900); assert.equal(data.profile.avatarUrl, '');
  assert.equal(data.profile.bio, undefined); assert.equal(data.profile.bannerUrl, undefined); assert.equal(data.profile.effect, 'orbit');
});

test('v4 server calls require a dedicated voice channel and older protocols receive an explicit upgrade error', async () => {
  const {channel,textChannel}=await setupTwoMembers(worker,env);
  assert.equal((await issue(textChannel.id)).data.error.code,'voice_channel_required');
  for(const body of [{},{protocolVersion:3}]) {
    const result=await post(`/v1/channels/${channel.id}/voice-ticket`,body);
    assert.equal(result.status,426);assert.equal(result.data.error.code,'voice_upgrade_required');
  }
  const alice=await join(channel.id);
  assert.equal(alice.welcome.protocolVersion,4);assert.equal(alice.ticket.protocolVersion,4);
  assert.equal((await post(`/v1/channels/${channel.id}/voice-lease`,{connectionId:alice.welcome.connectionId,protocolVersion:3})).status,426);
  const legacy=alice.socket.deserializeAttachment();delete legacy.protocolVersion;alice.socket.serializeAttachment(legacy);
  await send(alice,{type:'ping'});assert.equal(alice.socket.closed.code,4003);assert.match(alice.socket.closed.reason,/Refresh/);
});

test('server mute is persisted, respects moderation protections and keeps the room connected while suppressing all sender audio', async () => {
  const {server,channel}=await setupTwoMembers(worker,env),alice=await join(channel.id),bob=await join(channel.id,'bob');
  const path=uid=>`/v1/servers/${server.id}/members/${uid}/voice-mute`;
  assert.equal((await post(path('alice'),{muted:true},'bob')).status,403);
  assert.equal((await post(path('alice'),{muted:true})).data.error.code,'cannot_moderate_self');
  assert.equal((await post(path('bob'),{muted:'yes'})).status,400);
  await send(bob,{type:'state',muted:false,deafened:false,sharing:true,cameraOn:true});
  const muted=ok(await post(path('bob'),{muted:true}));
  assert.equal(muted.voiceMuted,true);assert.equal(muted.voiceWarning,undefined);
  assert.equal(bob.socket.closed,null);assert.equal(alice.socket.closed,null);
  assert.deepEqual(bob.socket.deserializeAttachment().permissions,{speak:false,share:true,camera:true,serverMuted:true});
  const event=alice.socket.sent.filter(packet=>packet.type==='peer-permissions').at(-1);
  assert.equal(event.peerId,'bob');assert.equal(event.muted,true);assert.equal(event.sharing,true);assert.equal(event.cameraOn,true);
  await send(bob,{type:'state',muted:false,deafened:false,sharing:true,cameraOn:true});
  assert.equal(bob.socket.deserializeAttachment().muted,true);assert.equal(bob.socket.closed,null);
  const before=alice.socket.sent.filter(packet=>packet.type==='signal').length;
  await send(bob,{...signal('alice',sdp('sendrecv','sendrecv','sendrecv','sendrecv')),negotiationId:'1-1'});
  assert.equal(bob.socket.sent.at(-1).code,'voice_server_muted');assert.equal(bob.socket.sent.at(-1).negotiationId,'1-1');
  assert.equal(alice.socket.sent.filter(packet=>packet.type==='signal').length,before);assert.equal(bob.socket.closed,null);
  await send(bob,signal('alice',sdp('recvonly','sendrecv','sendrecv','sendrecv')));
  assert.equal(bob.socket.sent.at(-1).code,'voice_server_muted','Screen audio cannot bypass a server mute');
  await send(bob,signal('alice',sdp('recvonly','sendrecv','recvonly','sendrecv')));
  assert.equal(alice.socket.sent.at(-1).type,'signal');
  now+=45000;
  const lease=ok(await post(`/v1/channels/${channel.id}/voice-lease`,{connectionId:bob.welcome.connectionId,protocolVersion:4},'bob'));
  assert.equal(lease.permissions.serverMuted,true);assert.equal(alice.socket.closed,null);
  const members=ok(await call(worker,env,`/v1/servers/${server.id}`)).members;
  assert.equal(members.find(member=>member.id==='bob')?.voiceMuted,true);
  const unmuted=ok(await post(path('bob'),{muted:false}));assert.equal(unmuted.voiceMuted,false);
  assert.equal(bob.socket.deserializeAttachment().muted,true);assert.equal(bob.socket.deserializeAttachment().permissions.speak,true);
});

test('a saved server mute survives leave/rejoin and kick removes its membership-scoped record', async () => {
  const {server,channel}=await setupTwoMembers(worker,env);
  ok(await post(`/v1/servers/${server.id}/members/bob/voice-mute`,{muted:true}));
  const bob=await join(channel.id,'bob');assert.equal(bob.welcome.permissions.serverMuted,true);assert.equal(bob.welcome.permissions.camera,true);
  await bob.room.webSocketClose(bob.socket);now+=4000;
  const rejoin=await join(channel.id,'bob');assert.equal(rejoin.welcome.permissions.speak,false);
  ok(await post(`/v1/servers/${server.id}/members/bob/moderate`,{action:'kick'}));
  assert.equal(await env.DB.prepare('SELECT 1 FROM server_voice_mutes WHERE server_id=? AND user_id=?').bind(server.id,'bob').first(),null);
});

test('four-slot validation separates camera permission, allows muted video, and rejects three-slot legacy descriptions', () => {
  const muted={speak:false,share:true,camera:true,serverMuted:true};
  assert.doesNotThrow(()=>validateVoiceSignal(signal('bob',sdp('recvonly','sendrecv','recvonly','sendrecv')),muted));
  assert.throws(()=>validateVoiceSignal(signal('bob',sdp('recvonly','sendrecv','recvonly','sendrecv')),{...muted,camera:false}),/camera/);
  assert.throws(()=>validateVoiceSignal(signal('bob',sdp('recvonly','sendrecv','sendonly','sendrecv')),muted),/server-muted/);
  assert.throws(()=>validateVoiceSignal(signal('bob',sdp().replace(/m=video 9 UDP\/TLS\/RTP\/SAVPF 96\r\na=recvonly\r\n$/,'')),{speak:true,share:true,camera:true}),/v4/);
  assert.doesNotThrow(()=>validateVoiceSignal({type:'signal',to:'bob',candidates:[{candidate:'candidate:test',sdpMLineIndex:3}]},muted));
  assert.throws(()=>validateVoiceSignal({type:'signal',to:'bob',candidates:[{candidate:'candidate:test',sdpMLineIndex:4}]},muted),/Invalid ICE/);
});

async function addTestMember(invite,uid) {
  ok(await call(worker,env,'/v1/bootstrap',{uid}));ok(await post('/v1/invites/join',{code:invite},uid));
}
async function groupFixture(count=3) {
  const base=await setupTwoMembers(worker,env), ids=['alice','bob'];
  for(let i=2;i<count;i++) {const id=`guest${i}`;await addTestMember(base.invite,id);ids.push(id);}
  for(const uid of ids.slice(1)) await env.DB.prepare("INSERT INTO friendships(user_low,user_high,requester_id,status,created_at,updated_at) VALUES(?,?,?,'accepted',?,?)")
    .bind(...['alice',uid].sort(),'alice',now,now).run();
  const group=ok(await post('/v1/groups',{name:'Raid squad',friendIds:ids.slice(1)}));
  return {...base,group,ids};
}

test('group calls have six seats, group removal revokes only the removed member and group ownership transfers safely', async () => {
  const {group,ids}=await groupFixture(7),calls=[];
  for(const uid of ids.slice(0,6)) calls.push(await join(group.channel.id,uid));
  assert.equal(calls[0].welcome.maxPeers,6);assert.match(calls[0].key,/^d\./);
  assert.equal((await issue(group.channel.id,ids[6])).data.error.code,'voice_room_full');
  ok(await call(worker,env,`/v1/groups/${group.channel.id}/members/bob`,{method:'DELETE'}));
  assert.equal(calls[1].socket.closed.code,4003);for(const item of calls.filter((_,i)=>i!==1)) assert.equal(item.socket.closed,null);
  assert.equal((await issue(group.channel.id,'bob')).status,403);
  const admitted=await join(group.channel.id,ids[6]);assert.equal(admitted.welcome.peers.length,5);
  ok(await call(worker,env,`/v1/groups/${group.channel.id}/members/alice`,{method:'DELETE'}));
  assert.equal(calls[0].socket.closed.code,4003);assert.equal(admitted.socket.closed,null);
});

test('blocking a direct-message participant immediately revokes the private call in both directions', async () => {
  const {bob}=await setupTwoMembers(worker,env),dm=ok(await post('/v1/dms',{handle:bob.handle})).channel;
  const aliceCall=await join(dm.id),bobCall=await join(dm.id,'bob');
  ok(await post('/v1/blocks',{userId:'bob'}));
  assert.equal(aliceCall.socket.closed.code,4003);assert.equal(bobCall.socket.closed.code,4003);
  assert.equal((await issue(dm.id)).status,403);assert.equal((await issue(dm.id,'bob')).status,403);
});

test('shared-room blocks filter welcomes and reject cross-block signals without disconnecting unblocked participants', async () => {
  const {channel,invite}=await setupTwoMembers(worker,env);await addTestMember(invite,'carol');
  ok(await post('/v1/blocks',{userId:'bob'}));
  const alice=await join(channel.id),bob=await join(channel.id,'bob'),carol=await join(channel.id,'carol');
  assert.equal(bob.welcome.peers.length,0);assert.deepEqual(carol.welcome.peers.map(peer=>peer.id).sort(),['alice','bob']);
  assert.equal(alice.socket.sent.some(packet=>packet.type==='peer-joined'&&packet.peer.id==='bob'),false);
  await send(alice,signal('bob'));assert.equal(alice.socket.sent.at(-1).code,'voice_peer_blocked');
  assert.equal(alice.socket.closed,null);assert.equal(bob.socket.closed,null);assert.equal(carol.socket.closed,null);
  await send(bob,signal('carol'));assert.equal(carol.socket.sent.at(-1).from,'bob');
  await bob.room.webSocketClose(bob.socket);
  assert.deepEqual(alice.socket.deserializeAttachment().blockedPeerIds,[],'Departed IDs cannot accumulate in bounded hibernation attachments');
});

test('blocks added during a shared call remove only that peer connection at lease refresh and unblock restores it', async () => {
  const {group}=await groupFixture(),alice=await join(group.channel.id),bob=await join(group.channel.id,'bob'),guest=await join(group.channel.id,'guest2');
  ok(await post('/v1/blocks',{userId:'bob'}));
  now+=45000;
  ok(await post(`/v1/channels/${group.channel.id}/voice-lease`,{connectionId:alice.welcome.connectionId,protocolVersion:4}));
  assert.equal(alice.socket.closed,null);assert.equal(bob.socket.closed,null);assert.equal(guest.socket.closed,null);
  assert.ok(alice.socket.sent.some(packet=>packet.type==='peer-left'&&packet.peerId==='bob'));
  assert.ok(bob.socket.sent.some(packet=>packet.type==='peer-left'&&packet.peerId==='alice'));
  await send(bob,signal('alice'));assert.equal(bob.socket.sent.at(-1).code,'voice_peer_blocked');
  ok(await call(worker,env,'/v1/blocks/bob',{method:'DELETE'}));
  ok(await post(`/v1/channels/${group.channel.id}/voice-lease`,{connectionId:bob.welcome.connectionId,protocolVersion:4},'bob'));
  assert.equal(alice.socket.sent.at(-1).type,'peer-joined');assert.equal(alice.socket.sent.at(-1).peer.id,'bob');
});

test('leases arriving after the mute commit but before its notification apply mute without evicting any member', async () => {
  const {server,channel}=await setupTwoMembers(worker,env),alice=await join(channel.id),bob=await join(channel.id,'bob');
  const initialRevision=(await alice.ctx.storage.get('control')).revision;
  let release,entered;const gate=new Promise(resolve=>{release=resolve}),waiting=new Promise(resolve=>{entered=resolve});
  const originalGet=rooms.get.bind(rooms);
  rooms.get=key=>{const stub=originalGet(key);return {fetch:async request=>{if(new URL(request.url).pathname==='/mute'){entered();await gate;}return stub.fetch(request);}};};
  const mutation=post(`/v1/servers/${server.id}/members/bob/voice-mute`,{muted:true});await waiting;
  const aliceLease=ok(await post(`/v1/channels/${channel.id}/voice-lease`,{connectionId:alice.welcome.connectionId,protocolVersion:4}));
  const bobLease=ok(await post(`/v1/channels/${channel.id}/voice-lease`,{connectionId:bob.welcome.connectionId,protocolVersion:4},'bob'));
  assert.equal(aliceLease.permissions.speak,true);assert.equal(bobLease.permissions.serverMuted,true);
  assert.equal(alice.socket.closed,null);assert.equal(bob.socket.closed,null);
  assert.equal((await alice.ctx.storage.get('control')).revision,initialRevision);
  assert.equal((await alice.ctx.storage.get('control')).muteRevision,1);
  release();assert.equal(ok(await mutation).voiceWarning,undefined);
  assert.equal(alice.socket.closed,null);assert.equal(bob.socket.closed,null);
});

test('stale leases overtaken by a mute notification retry once with fresh authorization and preserve the room', async () => {
  const {server,channel}=await setupTwoMembers(worker,env),alice=await join(channel.id),bob=await join(channel.id,'bob');
  let release,entered,count=0;const gate=new Promise(resolve=>{release=resolve}),waiting=new Promise(resolve=>{entered=resolve});
  const originalGet=rooms.get.bind(rooms);
  rooms.get=key=>{const stub=originalGet(key);return {fetch:async request=>{if(new URL(request.url).pathname==='/renew'&&++count<=2){if(count===2)entered();await gate;}return stub.fetch(request);}};};
  const aliceLease=post(`/v1/channels/${channel.id}/voice-lease`,{connectionId:alice.welcome.connectionId,protocolVersion:4});
  const bobLease=post(`/v1/channels/${channel.id}/voice-lease`,{connectionId:bob.welcome.connectionId,protocolVersion:4},'bob');
  await waiting;ok(await post(`/v1/servers/${server.id}/members/bob/voice-mute`,{muted:true}));release();
  assert.equal(ok(await aliceLease).permissions.speak,true);assert.equal(ok(await bobLease).permissions.serverMuted,true);
  assert.equal(count,4,'Each overtaken lease retries exactly once');assert.equal(alice.socket.closed,null);assert.equal(bob.socket.closed,null);
});

test('a mute that commits after ticket authorization still blocks final acceptance through its separate revision fence', async () => {
  const {server,channel}=await setupTwoMembers(worker,env),ticket=ok(await issue(channel.id,'bob'));
  let release,entered,paused=false;const gate=new Promise(resolve=>{release=resolve}),waiting=new Promise(resolve=>{entered=resolve});
  const prepare=env.DB.prepare.bind(env.DB);
  env.DB.prepare=sql=>{const statement=prepare(sql);if(!sql.startsWith('SELECT s.auth_revision,COALESCE(v.revision,0) AS mute_revision'))return statement;
    const bind=statement.bind.bind(statement);statement.bind=(...args)=>{const bound=bind(...args);if(args[0]!=='bob'||paused)return bound;
      const first=bound.first.bind(bound);bound.first=async(...columns)=>{const result=await first(...columns);paused=true;entered();await gate;return result;};return bound;};return statement;};
  const pending=upgrade(ticket);await waiting;
  ok(await post(`/v1/servers/${server.id}/members/bob/voice-mute`,{muted:true}));release();
  const result=await pending;assert.equal(result.status,409);assert.equal((await result.json()).error.code,'permissions_changed');
  assert.equal(rooms.record(`s.${server.id}`).ctx.sockets.length,0);
});

test('kicking a server-muted member still advances the access fence and closes only that member', async () => {
  const {server,channel}=await setupTwoMembers(worker,env),alice=await join(channel.id),bob=await join(channel.id,'bob');
  ok(await post(`/v1/servers/${server.id}/members/bob/voice-mute`,{muted:true}));
  const before=await alice.ctx.storage.get('control');
  ok(await post(`/v1/servers/${server.id}/members/bob/moderate`,{action:'kick'}));
  const after=await alice.ctx.storage.get('control');assert.ok(after.revision>before.revision);assert.equal(after.muteRevision,before.muteRevision+1);
  assert.equal(bob.socket.closed.code,4003);assert.equal(alice.socket.closed,null);assert.equal((await issue(channel.id,'bob')).status,403);
});
