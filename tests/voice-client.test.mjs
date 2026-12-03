import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceSession, getVoiceCapabilities } from '../web/voice.js';

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

class Track extends EventTarget {
  constructor(kind) { super(); this.kind = kind; this.id = crypto.randomUUID(); this.enabled = true; this.readyState = 'live'; this.stops = 0; }
  stop() { this.readyState = 'ended'; this.stops++; }
  endByBrowser() { this.stop(); this.dispatchEvent(new Event('ended')); }
}
class Stream {
  constructor(tracks = []) { this.id = crypto.randomUUID(); this.tracks = [...tracks]; }
  getTracks() { return [...this.tracks]; }
  getAudioTracks() { return this.tracks.filter(track => track.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter(track => track.kind === 'video'); }
  addTrack(track) { if (!this.tracks.includes(track)) this.tracks.push(track); }
  removeTrack(track) { this.tracks = this.tracks.filter(item => item !== track); }
}
class Sender {
  constructor() { this.track = null; this.parameters = { encodings: [{}] }; this.replaced = []; }
  async replaceTrack(track) { this.track = track; this.replaced.push(track); }
  getParameters() { return structuredClone(this.parameters); }
  async setParameters(value) { this.parameters = value; }
}
class Clock {
  constructor() { this.time = 1000000; this.tasks = new Map(); this.next = 0; }
  setTimeout = (fn, ms) => { const id = ++this.next; this.tasks.set(id, { fn, due: this.time + ms }); return id; };
  clearTimeout = id => this.tasks.delete(id);
  async advance(ms) {
    const end = this.time + ms;
    while (true) {
      const ready = [...this.tasks].filter(([, item]) => item.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!ready) break;
      this.time = ready[1].due; this.tasks.delete(ready[0]); ready[1].fn(); await flush();
    }
    this.time = end; await flush();
  }
}

const peer = (id = 'bob', extra = {}) => ({
  id, profile: { id, displayName: id.toUpperCase(), handle: id }, permissions: { speak: true, share: true, camera: true, serverMuted: false },
  muted: true, deafened: false, sharing: false, cameraOn:false, ...extra
});

function harness(options = {}) {
  const clock = new Clock(), sockets = [], pcs = [], apiCalls = [], errors = [], changes = [];
  const mediaCalls = { mic: 0, screen: 0, camera:0, constraints:[] }, media = { mic: new Stream([new Track('audio')]), screen: new Stream([new Track('video'), new Track('audio')]), camera:new Stream([new Track('video')]) };
  class PC {
    constructor(config) {
      this.config = config; this.transceivers = []; this.connectionState = 'new'; this.signalingState = 'stable';
      this.localDescription = null; this.remoteDescription = null; this.candidates = []; this.rollbacks = 0; this.closed = false; this.negotiated = false; pcs.push(this);
    }
    addTransceiver(kind, init) { const transceiver = { kind, ...init, sender: new Sender(), receiver: { track: new Track(kind) }, mid: null }; this.transceivers.push(transceiver); return transceiver; }
    getTransceivers() { return this.transceivers; }
    async setLocalDescription(description) {
      const type = description?.type || (this.signalingState === 'have-remote-offer' ? 'answer' : 'offer');
      if (type === 'rollback') { this.rollbacks++; this.localDescription=null; this.signalingState='stable'; return; }
      if (type === 'offer') for (let i = 0; i < this.transceivers.length; i++) this.transceivers[i].mid ??= String(i);
      this.localDescription = { type, sdp: `v=0\r\n${this.transceivers.map(t => `m=${t.kind} 9 UDP/TLS/RTP/SAVPF 111\r\na=${t.direction}`).join('\r\n')}` };
      this.signalingState = type === 'offer' ? 'have-local-offer' : 'stable';
      if (type === 'answer') this.negotiated = true;
    }
    async setRemoteDescription(description) {
      if (description.type === 'offer' && this.signalingState === 'have-local-offer') {
        this.rollbacks++;
        if (!this.negotiated) for (const transceiver of this.transceivers) transceiver.mid = null;
      }
      if (description.type === 'offer') {
        // W3C WebRTC: remote offers do not reuse unassociated entries created
        // through addTransceiver(). A symmetric precreation implementation
        // therefore creates eight entries here and fails the layout regression.
        const kinds = [...description.sdp.matchAll(/^m=(audio|video) /gm)].map(match => match[1]);
        for (const [index, kind] of (kinds.length ? kinds : ['audio', 'video', 'audio', 'video']).entries()) {
          if (!this.transceivers.some(transceiver => transceiver.mid === String(index))) {
            const transceiver = this.addTransceiver(kind, { direction: 'recvonly' }); transceiver.mid = String(index);
          }
        }
      }
      this.remoteDescription = description; this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
      if (description.type === 'answer') this.negotiated = true;
    }
    async addIceCandidate(candidate) { if (!this.remoteDescription) throw new Error('Remote description required before ICE'); this.candidates.push(candidate); }
    close() { this.closed = true; this.connectionState = 'closed'; this.signalingState = 'closed'; }
    async negotiate() { await this.onnegotiationneeded?.(); }
    connect() { this.connectionState = 'connected'; this.onconnectionstatechange?.(); }
    track(index) { const transceiver = this.transceivers[index]; this.ontrack?.({ transceiver, track: transceiver.receiver.track, streams: [] }); return transceiver.receiver.track; }
  }
  class WS {
    constructor(url) {
      this.url = url; this.readyState = 1; this.bufferedAmount = 0; this.sent = []; this.closed = false; sockets.push(this);
      if (options.autoWelcome !== false) queueMicrotask(() => this.emit({
        type: 'welcome', protocolVersion:4, selfId: options.uid || 'alice', connectionId: `connection-${sockets.length}`,
        peers: options.peers || [], permissions: options.permissions || { speak: true, share: true, camera: true, serverMuted: false },
        maxPeers: options.maxPeers || 6, expiresAt: clock.time + 90000, sessionEndsAt: clock.time + 3300000,
        ...(options.welcome || {})
      }));
    }
    send(value) { const data = JSON.parse(value); this.sent.push(data); if (data.type === 'ping' && options.pong !== false) queueMicrotask(() => this.emit({ type: 'pong' })); }
    emit(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
    close(code, reason) { this.closed = true; this.readyState = 3; this.closeCode = code; this.closeReason = reason; }
    serverClose(code = 1006) { this.closed = true; this.readyState = 3; this.onclose?.({ code }); }
  }
  const api = async (path, init) => {
    apiCalls.push({ path, init });
    if (path.endsWith('/voice-ticket')) {
      if (options.ticketPromise) return options.ticketPromise;
      return { protocolVersion:4, ticket: 'single-use-ticket', wsUrl: 'wss://voice.example/v1/voice/s.room', expiresAt: clock.time + 30000, iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }], permissions: options.permissions || { speak: true, share: true, camera: true, serverMuted: false }, maxPeers: options.maxPeers || 6, renewAfterMs: 45000, ...options.ticket };
    }
    if (options.leaseError) throw options.leaseError;
    return { permissions: options.renewPermissions || options.permissions || { speak: true, share: true, camera: true, serverMuted: false }, expiresAt: clock.time + 90000, sessionEndsAt: 4300000 };
  };
  const platform = {
    RTCPeerConnection: PC, MediaStream: Stream, WebSocket: WS, secureContext: true,
    mediaDevices: {
      getUserMedia: constraints => { mediaCalls.constraints.push(constraints); if (constraints.video) { mediaCalls.camera++; return options.getCamera ? options.getCamera() : Promise.resolve(media.camera); } mediaCalls.mic++; return options.getMic ? options.getMic() : Promise.resolve(media.mic); },
      getDisplayMedia: () => { mediaCalls.screen++; return options.getScreen ? options.getScreen() : Promise.resolve(media.screen); }
    },
    eventTarget: new EventTarget(), now: () => clock.time, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout
  };
  const session = new VoiceSession({ api, platform, onError: error => errors.push(error), onChange: state => changes.push(state) });
  return { session, clock, sockets, pcs, apiCalls, errors, changes, media, mediaCalls, platform, options,
    join: async (args = {}) => { await session.join({ channelId: 'channel-1', channelName: 'general', user: { id: options.uid || 'alice', displayName: 'Alice' }, ...args }); await flush(); return sockets.at(-1); }
  };
}

test('Voice feature detection explains HTTPS and screen-capture limitations', () => {
  const h = harness();
  assert.equal(getVoiceCapabilities(h.platform).voice, true);
  assert.equal(getVoiceCapabilities({ ...h.platform, secureContext: false }).voice, false);
  assert.match(getVoiceCapabilities({ ...h.platform, secureContext: false }).reason, /HTTPS/);
  assert.equal(getVoiceCapabilities({ ...h.platform, mediaDevices: {} }).screenShare, false);
  assert.equal(getVoiceCapabilities({ ...h.platform, mediaDevices: {} }).voice, true);
});

test('Joining uses an authenticated one-use ticket, starts muted, and does not capture a microphone', async () => {
  const h = harness(), ws = await h.join();
  assert.equal(h.session.getState().status, 'connected');
  assert.equal(h.session.getState().muted, true);
  assert.equal(h.mediaCalls.mic, 0);
  assert.equal(h.mediaCalls.screen, 0);
  assert.equal(new URL(ws.url).searchParams.get('ticket'), 'single-use-ticket');
  assert.deepEqual(h.apiCalls[0], { path: '/v1/channels/channel-1/voice-ticket', init: { method: 'POST', body: {protocolVersion:4} } });
  assert.equal(h.session.getState().participants.length, 1);
  assert.equal(h.session.getState().participants[0].isSelf, true);
  assert.equal(h.session.getState().participants[0].profile.id, 'alice');
  h.session.leave();
});

test('Mismatched server identity fails closed before audio or peer negotiation', async () => {
  const h = harness({ welcome: { selfId: 'imposter' } });
  await assert.rejects(h.join(), /identity/);
  assert.equal(h.session.getState().status, 'error');
  assert.equal(h.sockets[0].closed, true);
  assert.equal(h.pcs.length, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('Denied microphone access keeps listening and an explicit retry can enable speech', async () => {
  let denied = true;
  const mic = new Stream([new Track('audio')]);
  const h = harness({ getMic: () => denied ? Promise.reject(Object.assign(new Error('Denied'), { name: 'NotAllowedError' })) : Promise.resolve(mic) });
  await h.join();
  await assert.rejects(h.session.setMuted(false), /still listening/);
  assert.equal(h.session.getState().status, 'connected');
  assert.equal(h.session.getState().muted, true);
  denied = false; await h.session.setMuted(false);
  assert.equal(h.session.getState().muted, false);
  assert.equal(mic.getAudioTracks()[0].enabled, true);
  assert.equal(h.mediaCalls.mic, 2);
  await h.session.setMuted(true);
  assert.equal(mic.getAudioTracks()[0].enabled, false);
  h.session.leave(); assert.equal(mic.getAudioTracks()[0].readyState, 'ended');
});

test('A microphone permission result arriving after Leave is stopped and cannot resurrect the call', async () => {
  const wait = deferred(), mic = new Stream([new Track('audio')]);
  const h = harness({ getMic: () => wait.promise });
  await h.join(); const operation = h.session.setMuted(false);
  assert.equal(h.mediaCalls.mic, 1); h.session.leave(); wait.resolve(mic); await operation;
  assert.equal(mic.getAudioTracks()[0].readyState, 'ended');
  assert.equal(h.session.getState().status, 'idle');
  assert.equal(h.session.getState().localStream, null);
});

test('Mute wins over an earlier Unmute whose browser permission dialog is still open', async () => {
  const wait = deferred(), mic = new Stream([new Track('audio')]);
  const h = harness({ getMic: () => wait.promise }); await h.join();
  const unmuting = h.session.setMuted(false);
  await h.session.setMuted(true); wait.resolve(mic); await unmuting;
  assert.equal(h.session.getState().muted, true);
  assert.equal(h.session.getState().localStream, null);
  assert.equal(mic.getAudioTracks()[0].readyState, 'ended');
  assert.equal(h.sockets[0].sent.filter(packet => packet.type === 'state').at(-1).muted, true);
  h.session.leave();
});

test('Deafen wins over an earlier pending Unmute and cannot be cleared by a late permission result', async () => {
  const wait = deferred(), mic = new Stream([new Track('audio')]);
  const h = harness({ getMic: () => wait.promise }); await h.join();
  const unmuting = h.session.setMuted(false);
  h.session.setDeafened(true); wait.resolve(mic); await unmuting;
  assert.equal(h.session.getState().muted, true);
  assert.equal(h.session.getState().deafened, true);
  assert.equal(mic.getAudioTracks()[0].readyState, 'ended');
  h.session.leave();
});

test('Screen picker opens synchronously and cancelled late capture is stopped', async () => {
  const wait = deferred(), screen = new Stream([new Track('video'), new Track('audio')]);
  const h = harness({ getScreen: () => wait.promise }); await h.join();
  const operation = h.session.startScreenShare();
  assert.equal(h.mediaCalls.screen, 1, 'Picker invocation must happen before awaiting any network or scheduling work');
  await h.session.stopScreenShare(); wait.resolve(screen); await operation;
  assert.equal(h.session.getState().sharing, false);
  assert.ok(screen.getTracks().every(track => track.readyState === 'ended'));
  h.session.leave();
});

test('Microphone, screen video, and optional screen audio occupy stable separate senders', async () => {
  const h = harness({ peers: [peer()] }); await h.join();
  await h.session.setMuted(false); await h.session.startScreenShare();
  const pc = h.pcs[0], tx = pc.getTransceivers();
  assert.deepEqual(tx.map(t => t.kind), ['audio', 'video', 'audio', 'video']);
  assert.equal(tx[0].sender.track, h.media.mic.getAudioTracks()[0]);
  assert.equal(tx[1].sender.track, h.media.screen.getVideoTracks()[0]);
  assert.equal(tx[2].sender.track, h.media.screen.getAudioTracks()[0]);
  assert.equal(tx[1].sender.parameters.encodings[0].maxBitrate, 1200000);
  assert.equal(tx[1].sender.parameters.encodings[0].maxFramerate, 15);
  const localScreen = h.session.getState().localScreen;
  assert.equal(localScreen.getTracks().length, 2);
  h.media.screen.getVideoTracks()[0].endByBrowser(); await flush();
  assert.equal(h.session.getState().sharing, false);
  assert.equal(h.media.screen.getAudioTracks()[0].readyState, 'ended');
  assert.equal(tx[1].sender.track, null); assert.equal(tx[2].sender.track, null);
  assert.equal(tx[0].sender.track, h.media.mic.getAudioTracks()[0]);
  h.session.leave();
});

test('Deafen actually disables remote sound and the microphone, then restores the previous mute state', async () => {
  const h = harness({ peers: [peer('bob', { muted: false, sharing: true })] }); await h.join(); await h.session.setMuted(false);
  const pc = h.pcs[0], audio = pc.track(0), video = pc.track(1), screenAudio = pc.track(2);
  assert.equal(audio.enabled, true); assert.equal(screenAudio.enabled, true);
  h.session.setDeafened(true);
  assert.equal(audio.enabled, false); assert.equal(screenAudio.enabled, false);
  assert.equal(video.enabled, true); assert.equal(h.media.mic.getAudioTracks()[0].enabled, false);
  assert.equal(h.session.getState().muted, true);
  h.session.setDeafened(false);
  assert.equal(audio.enabled, true); assert.equal(screenAudio.enabled, true);
  assert.equal(h.media.mic.getAudioTracks()[0].enabled, true);
  await h.session.setMuted(true); h.session.setDeafened(true); h.session.setDeafened(false);
  assert.equal(h.session.getState().muted, true);
  h.session.leave();
});

test('Listen-only channel permissions use recvonly SDP and reject capture actions', async () => {
  const h = harness({ permissions: { speak: false, share: false, camera: false, serverMuted: false }, peers: [peer()] }); await h.join();
  assert.deepEqual(h.pcs[0].getTransceivers().map(tx => tx.direction), ['recvonly', 'recvonly', 'recvonly', 'recvonly']);
  await h.pcs[0].negotiate();
  assert.doesNotMatch(h.pcs[0].localDescription.sdp, /sendrecv|sendonly/);
  await assert.rejects(h.session.setMuted(false), /cannot use the microphone/);
  await assert.rejects(h.session.startScreenShare(), /cannot share/);
  assert.equal(h.mediaCalls.mic, 0); assert.equal(h.mediaCalls.screen, 0);
  h.session.leave();
});

test('Untrusted remote media is suppressed unless the server grants peer media permissions', async () => {
  const h = harness({ peers: [peer('bob', { muted: false, sharing: true, permissions: { speak: false, share: false, camera: false, serverMuted: false } })] });
  const ws = await h.join(), pc = h.pcs[0];
  const tracks = [pc.track(0), pc.track(1), pc.track(2)];
  assert.ok(tracks.every(track => !track.enabled));
  ws.emit({ type: 'peer-state', peerId: 'bob', muted: false, deafened: false, sharing: true }); await flush();
  assert.ok(tracks.every(track => !track.enabled));
  assert.equal(h.session.getState().participants[1].screenStream, null);
  h.session.leave();
});

test('Lease renewal happens at45seconds, extends expiry, and applies revoked capture permissions', async () => {
  const h = harness({ peers: [peer()], renewPermissions: { speak: false, share: false, camera: false, serverMuted: false } }); await h.join();
  h.pcs[0].connect(); await h.session.setMuted(false); await h.session.startScreenShare();
  await h.clock.advance(45000);
  const lease = h.apiCalls.find(call => call.path.endsWith('/voice-lease'));
  assert.equal(lease.init.body.connectionId, 'connection-1');
  assert.equal(h.session.getState().expiresAt, 1135000);
  assert.equal(h.session.getState().sharing, false); assert.equal(h.session.getState().muted, true);
  assert.ok(h.media.mic.getTracks().every(track => track.readyState === 'ended'));
  assert.ok(h.media.screen.getTracks().every(track => track.readyState === 'ended'));
  assert.deepEqual(h.pcs[0].getTransceivers().map(tx => tx.direction), ['recvonly', 'recvonly', 'recvonly', 'recvonly']);
  h.session.leave();
});

test('A rejected permission lease ends the call and releases every captured track', async () => {
  const h = harness({ leaseError: new Error('Server permissions changed') }); await h.join();
  await h.session.setMuted(false); await h.session.startScreenShare(); await h.clock.advance(45000);
  assert.equal(h.session.getState().status, 'error');
  assert.match(h.session.getState().error, /permissions changed/);
  assert.ok([...h.media.mic.getTracks(), ...h.media.screen.getTracks()].every(track => track.readyState === 'ended'));
  assert.equal(h.sockets[0].closed, true); assert.equal(h.clock.tasks.size, 0);
});

test('Unexpected socket closure clears timers, peers, remote playback, microphone and screenshare', async () => {
  const h = harness({ peers: [peer('bob', { muted: false, sharing: true })] }), ws = await h.join();
  await h.session.setMuted(false); await h.session.startScreenShare();
  const remote = [h.pcs[0].track(0), h.pcs[0].track(1), h.pcs[0].track(2)];
  ws.serverClose(4003); await flush();
  assert.equal(h.session.getState().status, 'error'); assert.equal(h.session.getState().participants.length, 0);
  assert.equal(h.pcs[0].closed, true); assert.equal(h.clock.tasks.size, 0);
  assert.ok([...h.media.mic.getTracks(), ...h.media.screen.getTracks(), ...remote].every(track => track.readyState === 'ended'));
  await h.clock.advance(300000); assert.equal(h.sockets.length, 1, 'No automatic reconnect loop consumes quota');
});

test('Only server membership events create peers and peer-left removes their media immediately', async () => {
  const h = harness(), ws = await h.join();
  ws.emit({ type: 'signal', from: 'outsider', description: { type: 'offer', sdp: 'v=0' } }); await flush();
  assert.equal(h.pcs.length, 0);
  ws.emit({ type: 'peer-joined', peer: peer() }); await flush();
  assert.equal(h.session.getState().participants.length, 2);
  const remote = h.pcs[0].track(0);
  ws.emit({ type: 'peer-left', peerId: 'bob', reason: 'revoked' }); await flush();
  assert.equal(h.session.getState().participants.length, 1); assert.equal(remote.readyState, 'ended');
  assert.equal(h.pcs[0].closed, true);
  h.session.leave();
});

test('An in-flight ICE batch for a departed peer does not end the remaining room call', async () => {
  const h = harness({ peers: [peer('bob'), peer('carol')] }), ws = await h.join();
  await h.session.setMuted(false);
  h.pcs[0].onicecandidate({ candidate: { toJSON: () => ({ candidate: 'late-bob-ice', sdpMid: '0' }) } });
  ws.emit({ type: 'error', code: 'voice_peer_missing', message: 'The signal recipient has left this voice room.' });
  ws.emit({ type: 'peer-left', peerId: 'bob' }); await flush();
  assert.equal(h.session.getState().status, 'connected');
  assert.deepEqual(h.session.getState().participants.map(person => person.id), ['alice', 'carol']);
  assert.equal(h.pcs[0].closed, true); assert.equal(h.pcs[1].closed, false);
  assert.equal(h.media.mic.getAudioTracks()[0].readyState, 'live');
  assert.equal(ws.closed, false); assert.equal(h.errors.length, 0);
  h.session.leave();
});

test('Outgoing ICE is batched at16candidates, and early incoming ICE waits for SDP', async () => {
  const h = harness({ peers: [peer()] }), ws = await h.join(), pc = h.pcs[0];
  await pc.negotiate();
  for (let i = 0; i < 18; i++) pc.onicecandidate({ candidate: { toJSON: () => ({ candidate: `candidate-${i}`, sdpMid: '0' }) } });
  assert.equal(ws.sent.filter(message => message.candidates).length, 1);
  assert.equal(ws.sent.find(message => message.candidates).candidates.length, 16);
  await h.clock.advance(100);
  assert.equal(ws.sent.filter(message => message.candidates)[1].candidates.length, 2);
  ws.emit({ type: 'signal', from: 'bob', candidates: [{ candidate: 'remote', sdpMid: '0' }] }); await flush();
  assert.equal(pc.candidates.length, 0);
  ws.emit({ type: 'signal', from: 'bob', description: { type: 'answer', sdp: 'v=0\r\n' } }); await flush();
  assert.equal(pc.candidates.length, 1);
  assert.equal(pc.remoteDescription.type, 'answer');
  h.session.leave();
});

test('Perfect negotiation ignores an impolite collision but a polite peer rolls back and answers', async () => {
  const impolite = harness({ peers: [peer('bob')] }), first = await impolite.join(), pc = impolite.pcs[0];
  await pc.negotiate();
  first.emit({ type: 'signal', from: 'bob', description: { type: 'offer', sdp: 'colliding offer' } });
  first.emit({ type: 'signal', from: 'bob', candidates: [{ candidate: 'colliding candidate' }] }); await flush();
  assert.equal(pc.remoteDescription, null); assert.equal(pc.candidates.length, 0);
  first.emit({ type: 'signal', from: 'bob', description: { type: 'answer', sdp: 'valid answer' } }); await flush();
  assert.equal(pc.remoteDescription.type, 'answer'); impolite.session.leave();

  const polite = harness({ uid: 'zoe', peers: [peer('bob')] }), second = await polite.join(), other = polite.pcs[0];
  second.emit({ type: 'signal', from: 'bob', description: { type: 'offer', sdp: 'initial offer' } }); await flush();
  await other.negotiate();
  second.emit({ type: 'signal', from: 'bob', description: { type: 'offer', sdp: 'colliding offer' } }); await flush();
  assert.equal(other.rollbacks, 1); assert.equal(other.localDescription.type, 'answer');
  assert.equal(other.signalingState, 'stable'); polite.session.leave();
});

test('Only the initial offerer precreates transceivers; the answerer adopts exactly four browser-created slots', async () => {
  const h = harness({ uid: 'zoe', peers: [peer('bob')] }), ws = await h.join(), pc = h.pcs[0];
  assert.equal(pc.getTransceivers().length, 0, 'Answerer must not precreate addTransceiver entries');
  await h.session.setMuted(false); await h.session.startScreenShare();
  await pc.negotiate();
  assert.equal(ws.sent.filter(packet => packet.description).length, 0, 'The answerer cannot negotiate before the initial offer');
  ws.emit({ type: 'signal', from: 'bob', description: { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendrecv\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendrecv\r\n' } });
  await flush();
  assert.equal(pc.getTransceivers().length, 4);
  assert.equal(pc.localDescription.type, 'answer');
  assert.equal(pc.getTransceivers()[0].sender.track, h.media.mic.getAudioTracks()[0]);
  assert.equal(pc.getTransceivers()[1].sender.track, h.media.screen.getVideoTracks()[0]);
  assert.equal(pc.getTransceivers()[2].sender.track, h.media.screen.getAudioTracks()[0]);
  await pc.negotiate();
  assert.equal(pc.localDescription.type, 'offer');
  assert.equal(pc.localDescription.sdp.match(/^m=/gm).length, 4);
  h.session.leave();
});

test('Live permission revocation cancels an outstanding screen picker without leaking capture', async () => {
  const wait = deferred(), screen = new Stream([new Track('video'), new Track('audio')]);
  const h = harness({ getScreen: () => wait.promise }), ws = await h.join();
  const operation = h.session.startScreenShare();
  ws.emit({ type: 'permissions', permissions: { speak: true, share: false } }); await flush();
  wait.resolve(screen); await operation;
  assert.equal(h.session.getState().sharing, false); assert.equal(h.session.getState().permissions.share, false);
  assert.ok(screen.getTracks().every(track => track.readyState === 'ended'));
  h.session.leave();
});

test('Switching rooms closes the previous peer connections and creates new isolated local streams', async () => {
  const h = harness({ peers: [peer()] }); await h.join(); await h.session.setMuted(false);
  const oldStream = h.session.getState().localStream, oldSocket = h.sockets[0], oldPC = h.pcs[0];
  await h.join({ channelId: 'channel-2', channelName: 'new-room' });
  assert.equal(oldSocket.closed, true); assert.equal(oldPC.closed, true);
  assert.ok(oldStream.getTracks().every(track => track.readyState === 'ended'));
  assert.equal(h.session.getState().channelId, 'channel-2'); assert.equal(h.session.getState().localStream, null);
  assert.equal(h.session.getState().muted, true); h.session.leave();
});

test('A ticket request resolving after Leave does not open a socket', async () => {
  const wait = deferred(), h = harness({ ticketPromise: wait.promise });
  const joining = h.join(); h.session.leave();
  wait.resolve({ ticket: 'late', wsUrl: 'wss://voice.example/ws', permissions: { speak: true, share: true, camera: true, serverMuted: false } });
  await joining; assert.equal(h.sockets.length, 0); assert.equal(h.session.getState().status, 'idle');
});

test('Missing welcome times out, and pagehide leaves an established call without reconnecting', async () => {
  const h = harness({ autoWelcome: false });
  const joining = h.join(); joining.catch(() => {}); await flush(); await h.clock.advance(20000);
  await assert.rejects(joining, /did not respond/);
  assert.equal(h.session.getState().status, 'error'); assert.equal(h.clock.tasks.size, 0);
  const active = harness(); await active.join(); await active.session.setMuted(false);
  active.platform.eventTarget.dispatchEvent(new Event('pagehide'));
  assert.equal(active.session.getState().status, 'idle');
  assert.ok(active.media.mic.getTracks().every(track => track.readyState === 'ended'));
});

test('Camera is explicit video-only capture with bounded quality and its own fourth sender', async () => {
  const h = harness({peers:[peer()]}), ws=await h.join();
  assert.equal(h.mediaCalls.camera,0);
  await h.session.startScreenShare(); await h.session.startCamera();
  const state=h.session.getState(), tx=h.pcs[0].getTransceivers();
  assert.equal(h.mediaCalls.camera,1); assert.equal(h.mediaCalls.mic,0);
  assert.deepEqual(h.mediaCalls.constraints[0],{audio:false,video:{width:{ideal:1280,max:1280},height:{ideal:720,max:720},frameRate:{ideal:15,max:15},facingMode:'user'}});
  assert.equal(state.cameraOn,true); assert.equal(state.participants[0].cameraStream,state.localCamera);
  assert.notEqual(state.localCamera,state.localScreen);
  assert.equal(tx[3].sender.track,h.media.camera.getVideoTracks()[0]);
  assert.equal(tx[3].sender.parameters.encodings[0].maxBitrate,800000);
  assert.equal(tx[3].sender.parameters.encodings[0].maxFramerate,15);
  assert.equal(ws.sent.filter(packet=>packet.type==='state').at(-1).cameraOn,true);
  await h.session.stopCamera();
  assert.equal(h.session.getState().cameraOn,false); assert.equal(tx[3].sender.track,null);
  assert.equal(h.media.camera.getVideoTracks()[0].readyState,'ended');
  assert.equal(h.session.getState().sharing,true); assert.equal(h.media.screen.getVideoTracks()[0].readyState,'live');
  h.session.leave();
});

test('Camera denial leaves listening available and a cancelled late camera permission result is stopped', async () => {
  const denied=harness({getCamera:()=>Promise.reject(Object.assign(new Error('denied'),{name:'NotAllowedError'}))}); await denied.join();
  await assert.rejects(denied.session.startCamera(),/Camera access was denied/);
  assert.equal(denied.session.getState().status,'connected'); assert.equal(denied.session.getState().cameraOn,false); denied.session.leave();
  for(const cancellation of ['stop','leave','revoke']) {
    const wait=deferred(), stream=new Stream([new Track('video')]), h=harness({getCamera:()=>wait.promise}),ws=await h.join();
    const pending=h.session.startCamera(); assert.equal(h.mediaCalls.camera,1);
    if(cancellation==='stop') await h.session.stopCamera();
    else if(cancellation==='leave') h.session.leave();
    else {ws.emit({type:'permissions',permissions:{speak:true,share:true,camera:false,serverMuted:false}});await flush();}
    wait.resolve(stream);await pending;
    assert.equal(h.session.getState().cameraOn,false); assert.equal(stream.getVideoTracks()[0].readyState,'ended');
    h.session.leave();
  }
});

test('Camera browser-ended, socket loss and leave stop capture and clear preview without stopping an unrelated share', async () => {
  const h=harness(),ws=await h.join();await h.session.startScreenShare();await h.session.startCamera();
  h.media.camera.getVideoTracks()[0].endByBrowser();await flush();
  assert.equal(h.session.getState().localCamera,null);assert.equal(h.session.getState().sharing,true);
  h.media.camera=new Stream([new Track('video')]); await h.session.startCamera();
  ws.serverClose();await flush();
  assert.equal(h.media.camera.getVideoTracks()[0].readyState,'ended'); assert.equal(h.session.getState().localCamera,null);
  assert.equal(h.media.screen.getVideoTracks()[0].readyState,'ended');
});

test('Live server mute keeps listening, camera and screen video while disabling both outgoing audio sources', async () => {
  const h=harness({peers:[peer()]}),ws=await h.join();
  await h.session.setMuted(false);await h.session.startScreenShare();await h.session.startCamera();
  ws.emit({type:'permissions',permissions:{speak:false,share:true,camera:true,serverMuted:true}});await flush();
  const state=h.session.getState(),tx=h.pcs[0].getTransceivers();
  assert.equal(state.status,'connected');assert.equal(state.permissions.serverMuted,true);assert.equal(state.muted,true);
  assert.equal(state.sharing,true);assert.equal(state.cameraOn,true);
  assert.equal(h.media.mic.getAudioTracks()[0].readyState,'ended');assert.equal(tx[0].sender.track,null);assert.equal(tx[2].sender.track,null);
  assert.equal(h.media.screen.getAudioTracks()[0].enabled,false); assert.equal(h.media.screen.getAudioTracks()[0].readyState,'ended');
  assert.equal(tx[1].sender.track,h.media.screen.getVideoTracks()[0]);assert.equal(tx[3].sender.track,h.media.camera.getVideoTracks()[0]);
  assert.deepEqual(tx.map(item=>item.direction),['recvonly','sendrecv','recvonly','sendrecv']);
  await assert.rejects(h.session.setMuted(false),/server-muted/);
  ws.emit({type:'permissions',permissions:{speak:true,share:true,camera:true,serverMuted:false}});await flush();
  assert.equal(h.session.getState().muted,true,'Removing server mute does not activate a microphone without user action');
  assert.equal(h.session.getState().cameraOn,true); h.session.leave();
});

test('Receiver suppresses a server-muted peer microphone and screen audio while retaining their video tiles', async () => {
  const h=harness({peers:[peer('bob',{muted:false,sharing:true,cameraOn:true})]}),ws=await h.join(),pc=h.pcs[0];
  const tracks=[pc.track(0),pc.track(1),pc.track(2),pc.track(3)];
  ws.emit({type:'peer-permissions',peerId:'bob',permissions:{speak:false,share:true,camera:true,serverMuted:true}});await flush();
  assert.deepEqual(tracks.map(track=>track.enabled),[false,true,false,true]);
  ws.emit({type:'peer-state',peerId:'bob',muted:false,sharing:true,cameraOn:true});await flush();
  assert.deepEqual(tracks.map(track=>track.enabled),[false,true,false,true]);
  const member=h.session.getState().participants.find(person=>person.id==='bob');
  assert.equal(member.cameraStream.getVideoTracks()[0],tracks[3]);assert.equal(member.screenStream.getVideoTracks()[0],tracks[1]);
  h.session.leave();
});

test('Blocking tears down only matching peers and ignores late blocked-peer membership or signaling events', async () => {
  const h=harness({peers:[peer('bob'),peer('carol')]}),ws=await h.join(),blocked=h.pcs[0],other=h.pcs[1];
  const remote=[blocked.track(0),blocked.track(1),blocked.track(2),blocked.track(3)];
  h.session.setBlockedUsers(['bob']);
  assert.equal(blocked.closed,true);assert.equal(other.closed,false);assert.ok(remote.every(track=>track.readyState==='ended'));
  ws.emit({type:'peer-joined',peer:peer('bob')});ws.emit({type:'signal',from:'bob',description:{type:'offer',sdp:'v=0'}});
  ws.emit({type:'error',code:'voice_peer_blocked'});await flush();
  assert.equal(h.session.getState().status,'connected');assert.deepEqual(h.session.getState().participants.map(person=>person.id),['alice','carol']);
  assert.equal(h.pcs.length,2);h.session.setBlockedUsers([]);ws.emit({type:'peer-joined',peer:peer('bob')});await flush();
  assert.equal(h.pcs.length,3);h.session.leave();
});

test('V3 ticket or welcome explicitly explains the required voice upgrade before any peer capture', async () => {
  for(const options of [{ticket:{protocolVersion:3}},{welcome:{protocolVersion:3}}]) {
    const h=harness(options);await assert.rejects(h.join(),/v4 update|updated/);
    assert.equal(h.pcs.length,0);assert.equal(h.mediaCalls.mic,0);assert.equal(h.mediaCalls.camera,0);
  }
});

test('A mute that overtakes an outgoing offer rolls back only that rejected SDP and retries audio as receive-only', async () => {
  const h=harness({peers:[peer()]}),ws=await h.join(),pc=h.pcs[0];await pc.negotiate();
  const first=ws.sent.filter(packet=>packet.description).at(-1);
  ws.emit({type:'error',code:'voice_server_muted',message:'A moderator has server-muted you.',peerId:'bob',negotiationId:first.negotiationId,descriptionType:'offer'});await flush();
  const retry=ws.sent.filter(packet=>packet.description).at(-1);
  assert.equal(h.session.getState().status,'connected');assert.equal(pc.rollbacks,1);assert.notEqual(retry.negotiationId,first.negotiationId);
  const directions=[...retry.description.sdp.matchAll(/a=(sendrecv|recvonly)/g)].map(match=>match[1]);
  assert.deepEqual(directions,['recvonly','sendrecv','recvonly','sendrecv']);
  ws.emit({type:'error',code:'voice_server_muted',peerId:'bob',negotiationId:first.negotiationId,descriptionType:'offer'});await flush();
  assert.equal(pc.rollbacks,1,'A late rejection cannot roll back a newer exchange');h.session.leave();
});
