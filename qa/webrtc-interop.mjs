// Optional native WebRTC interoperability check; not part of npm test.
// From the project root (supported OS/Node installation required):
//   npm install --prefix qa --no-save --ignore-scripts @roamhq/wrtc@0.10.0
//   node qa/webrtc-interop.mjs
//   NATIVE_LISTENER=alice node qa/webrtc-interop.mjs
//   NATIVE_LISTENER=bob node qa/webrtc-interop.mjs
// The last two commands exercise listen-only access on either side (POSIX shell).
// NATIVE_MUTE_RACE=offer or =answer additionally checks live mute/SDP ordering.
// Tests real native SDP, transceiver association, track mapping and renegotiation.
// No browser permission prompts, captured human media, RTP playback, cross-network
// connectivity or TURN reliability is asserted. Native libraries stay QA-only.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { VoiceSession } from '../web/voice.js';
import { validateVoiceSignal } from '../backend/src/voice.js';
const require = createRequire(import.meta.url);
const wrtc = require('@roamhq/wrtc');

// This native WebRTC binding predates the optional-description JS convenience
// signature. Both SDP creation and application still use real libwebrtc.
class NativePC extends wrtc.RTCPeerConnection {
  async setLocalDescription(description) {
    if (!description) description = this.signalingState === 'have-remote-offer' ? await this.createAnswer() : await this.createOffer();
    return super.setLocalDescription(description);
  }
}
const waitFor = async (condition, label, timeout = 15000) => {
  const until = Date.now() + timeout;
  while (!condition()) { if (Date.now() > until) throw new Error(`Timed out waiting for ${label}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};
const sockets = new Map(), sessions = new Map(), errors = [], packets = [];
let muteRaceArmed=false,muteRaceFired=false;
const access = new Map(['alice','bob'].map(uid => [uid,{speak:process.env.NATIVE_LISTENER!==uid,share:process.env.NATIVE_LISTENER!==uid,camera:process.env.NATIVE_LISTENER!==uid,serverMuted:false}]));
const descriptor = uid => ({ id: uid, profile: { id: uid, displayName: uid }, permissions: access.get(uid), ...sockets.get(uid)?.state });
class Socket {
  constructor(url) {
    this.uid = new URL(url).searchParams.get('ticket'); this.readyState = 1; this.bufferedAmount = 0;
    this.state = { muted: true, deafened: false, sharing: false, cameraOn:false };
    const others = [...sockets.keys()]; sockets.set(this.uid, this);
    queueMicrotask(() => {
      this.emit({ type: 'welcome', protocolVersion:4, selfId: this.uid, connectionId: `connection-${this.uid}`, peers: others.map(descriptor), permissions: access.get(this.uid), maxPeers: 6, expiresAt: Date.now() + 90000 });
      for (const uid of others) sockets.get(uid)?.emit({ type: 'peer-joined', peer: descriptor(this.uid) });
    });
  }
  emit(packet) { this.onmessage?.({ data: JSON.stringify(packet) }); }
  send(raw) {
    const packet = JSON.parse(raw); packets.push({ from: this.uid, ...packet });
    if (packet.type === 'signal') {
      // Exercise the real Worker-side protocol/permissions validator against
      // SDP produced by native libwebrtc, not a constructed mock description.
      if(muteRaceArmed && !muteRaceFired && packet.description?.type===process.env.NATIVE_MUTE_RACE) {
        muteRaceFired=true;
        const value={...access.get(this.uid),speak:false,serverMuted:true};access.set(this.uid,value);
        queueMicrotask(()=>this.emit({type:'permissions',permissions:value}));
        for(const [uid,socket] of sockets) if(uid!==this.uid) queueMicrotask(()=>socket.emit({type:'peer-permissions',peerId:this.uid,permissions:value,muted:true}));
      }
      try { validateVoiceSignal(packet, access.get(this.uid)); } catch (error) {
        if (error.code !== 'voice_server_muted') throw error;
        queueMicrotask(()=>this.emit({type:'error',code:error.code,message:error.message,peerId:packet.to,negotiationId:packet.negotiationId,descriptionType:packet.description?.type})); return;
      }
      queueMicrotask(() => sockets.get(packet.to)?.emit({ ...packet, from: this.uid }));
    } else if (packet.type === 'state') {
      this.state = { muted: packet.muted, deafened: packet.deafened, sharing: packet.sharing, cameraOn:packet.cameraOn };
      for (const [uid, socket] of sockets) if (uid !== this.uid) queueMicrotask(() => socket.emit({ type: 'peer-state', peerId: this.uid, permissions: access.get(this.uid), ...this.state }));
    } else if (packet.type === 'ping') queueMicrotask(() => this.emit({ type: 'pong' }));
  }
  close() {
    this.readyState = 3; sockets.delete(this.uid);
    for (const socket of sockets.values()) socket.emit({ type: 'peer-left', peerId: this.uid });
  }
}
const resources = new Map();
function makeSession(uid) {
  const micSource = new wrtc.nonstandard.RTCAudioSource(), mic = micSource.createTrack();
  const screenSource = new wrtc.nonstandard.RTCVideoSource(), screen = screenSource.createTrack();
  const screenAudioSource = new wrtc.nonstandard.RTCAudioSource(), screenAudio = screenAudioSource.createTrack();
  const cameraSource=new wrtc.nonstandard.RTCVideoSource(),camera=cameraSource.createTrack();
  resources.set(uid, { micSource, mic, screenSource, screen, screenAudioSource, screenAudio, cameraSource,camera });
  const api = async path => path.endsWith('/voice-ticket')
    ? { protocolVersion:4, ticket: uid, wsUrl: 'wss://native-test.invalid/voice', expiresAt: Date.now() + 30000, permissions: access.get(uid), maxPeers: 6, iceServers: [], renewAfterMs: 45000 }
    : { permissions: access.get(uid), expiresAt: Date.now() + 90000 };
  const session = new VoiceSession({ api, onError: error => errors.push({ uid, error: error.message, cause: error.cause?.message }), platform: {
    RTCPeerConnection: NativePC, MediaStream: wrtc.MediaStream, WebSocket: Socket, secureContext: true,
    eventTarget: new EventTarget(), mediaDevices: {
      getUserMedia: async constraints => new wrtc.MediaStream([constraints.video ? camera : mic]),
      getDisplayMedia: async () => new wrtc.MediaStream([screen, screenAudio])
    }
  } });
  sessions.set(uid, session); return session;
}

try {
  const alice = makeSession('alice'), bob = makeSession('bob');
  await alice.join({ channelId: 'room', user: { id: 'alice' } });
  if (access.get('alice').speak) { await alice.setMuted(false); await alice.startScreenShare(); await alice.startCamera(); }
  await bob.join({ channelId: 'room', user: { id: 'bob' } });
  if (access.get('bob').speak) {await bob.setMuted(false);await bob.startCamera();}
  await waitFor(() => [...sessions.values()].every(session => [...session._peers.values()].every(peer => peer.pc.signalingState === 'stable' && peer.pc.currentLocalDescription && peer.pc.currentRemoteDescription)), 'native offer/answer negotiation');
  const alicePC = alice._peers.get('bob').pc, bobPC = bob._peers.get('alice').pc;
  assert.equal(alicePC.getTransceivers().length, 4);
  assert.equal(bobPC.getTransceivers().length, 4);
  assert.equal(alicePC.currentLocalDescription.sdp.match(/^m=/gm).length, 4);
  assert.equal(bobPC.currentLocalDescription.sdp.match(/^m=/gm).length, 4);
  let aliceAtBob;
  if (access.get('alice').share) {
    await waitFor(() => bob.getState().participants.find(peer => peer.id === 'alice')?.screenStream?.getAudioTracks().length, 'remote microphone and screen-track mapping');
    aliceAtBob = bob.getState().participants.find(peer => peer.id === 'alice');
    assert.equal(aliceAtBob.stream.getAudioTracks().length, 1);
    assert.equal(aliceAtBob.screenStream.getVideoTracks().length, 1);
    assert.equal(aliceAtBob.screenStream.getAudioTracks().length, 1);
    await waitFor(()=>bob.getState().participants.find(peer=>peer.id==='alice')?.cameraStream?.getVideoTracks().length,'separate remote camera-track mapping');
    aliceAtBob=bob.getState().participants.find(peer=>peer.id==='alice');
    assert.equal(aliceAtBob.cameraStream.getVideoTracks().length,1);
    assert.notEqual(aliceAtBob.cameraStream,aliceAtBob.screenStream);
    assert.notEqual(aliceAtBob.cameraStream.getVideoTracks()[0],aliceAtBob.screenStream.getVideoTracks()[0]);
    bob.setDeafened(true);
    assert.equal(aliceAtBob.stream.getAudioTracks()[0].enabled, false);
    assert.equal(aliceAtBob.screenStream.getAudioTracks()[0].enabled, false);
    bob.setDeafened(false);
    assert.equal(aliceAtBob.stream.getAudioTracks()[0].enabled, true);
    if(process.env.NATIVE_MUTE_RACE) {
      muteRaceArmed=true;const before=packets.filter(packet=>packet.description).length;
      await bobPC.onnegotiationneeded();
      await waitFor(()=>muteRaceFired && packets.filter(packet=>packet.description).length>=before+3 && alicePC.signalingState==='stable' && bobPC.signalingState==='stable','mute overtaking a native '+process.env.NATIVE_MUTE_RACE);
      assert.equal(alice.status,'connected');assert.equal(bob.status,'connected');
      assert.equal(alicePC.getTransceivers().length,4);assert.equal(bobPC.getTransceivers().length,4);
    }
    const serverMuted={speak:false,share:true,camera:true,serverMuted:true};
    access.set('alice',serverMuted);
    sockets.get('alice').emit({type:'permissions',permissions:serverMuted});
    sockets.get('bob').emit({type:'peer-permissions',peerId:'alice',permissions:serverMuted,muted:true});
    await waitFor(()=>alicePC.getTransceivers()[0].sender.track===null && alicePC.getTransceivers()[2].sender.track===null && alicePC.signalingState==='stable' && bobPC.signalingState==='stable','server mute audio removal and renegotiation');
    assert.equal(alice.status,'connected');assert.equal(bob.status,'connected');
    assert.deepEqual(alicePC.getTransceivers().map(item=>item.direction),['recvonly','sendrecv','recvonly','sendrecv']);
    assert.equal(alice.getState().sharing,true);assert.equal(alice.getState().cameraOn,true);
    assert.equal(aliceAtBob.stream.getAudioTracks()[0].enabled,false);assert.equal(aliceAtBob.screenStream.getAudioTracks()[0].enabled,false);
    assert.equal(aliceAtBob.cameraStream.getVideoTracks()[0].enabled,true);
    await alice.stopScreenShare();
    await waitFor(() => !bob.getState().participants.find(peer => peer.id === 'alice').sharing, 'shared-screen stop signal');
    assert.equal(alicePC.getTransceivers()[1].sender.track, null);
    assert.equal(alicePC.getTransceivers()[2].sender.track, null);
    assert.equal(alicePC.getTransceivers()[3].sender.track,resources.get('alice').camera);
    await alice.stopCamera();await waitFor(()=>!bob.getState().participants.find(peer=>peer.id==='alice').cameraOn,'camera stop signal');
    assert.equal(alicePC.getTransceivers()[3].sender.track,null);
  }
  if (process.env.NATIVE_LISTENER) {
    const listener = process.env.NATIVE_LISTENER === 'alice' ? alicePC : bobPC;
    assert.ok(listener.getTransceivers().every(transceiver => transceiver.direction === 'recvonly'));
    assert.doesNotMatch(listener.currentLocalDescription.sdp, /a=sendrecv|a=sendonly/);
  }
  const beforeDescriptions = packets.filter(packet => packet.description).length;
  await bobPC.onnegotiationneeded();
  await waitFor(() => packets.filter(packet => packet.description).length >= beforeDescriptions + 2 && alicePC.signalingState === 'stable' && bobPC.signalingState === 'stable', 'renegotiation by the original answerer');
  assert.equal(alicePC.getTransceivers().length, 4);
  assert.equal(bobPC.getTransceivers().length, 4);
  assert.equal(alicePC.currentLocalDescription.sdp.match(/^m=/gm).length, 4);
  assert.equal(bobPC.currentLocalDescription.sdp.match(/^m=/gm).length, 4);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  console.log(JSON.stringify({ passedSDPNegotiation: true, engine: '@roamhq/wrtc 0.10.0 native libwebrtc M106', aliceTransceivers: alicePC.getTransceivers().length, bobTransceivers: bobPC.getTransceivers().length, listener: process.env.NATIVE_LISTENER || null, remoteMicTracks: aliceAtBob?.stream.getAudioTracks().length ?? null, remoteScreenVideoTracks: aliceAtBob?.screenStream.getVideoTracks().length ?? null, remoteScreenAudioTracks: aliceAtBob?.screenStream.getAudioTracks().length ?? null, remoteCameraTracks:aliceAtBob?.cameraStream.getVideoTracks().length??null, protocolVersion:4, muteRace:process.env.NATIVE_MUTE_RACE||null,muteRaceFired, serverMuteChecked:Boolean(aliceAtBob), descriptionsValidated: packets.filter(packet => packet.description).length, signalPacketsValidated: packets.filter(packet => packet.type === 'signal').length, actualMediaTransportVerified: false, limitation: 'This native SDP check does not test browser capture permission prompts, decoded RTP playback, cross-network ICE connectivity, or TURN reliability.', errors }, null, 2));
} catch (error) {
  console.error(error.stack); console.error(JSON.stringify({ errors, packets: packets.map(packet => ({ type: packet.type, from: packet.from, to: packet.to, descriptionType: packet.description?.type })), states: [...sessions].map(([uid, session]) => ({ uid, status: session.status, participants: session.getState().participants.map(peer => ({ id: peer.id, state: peer.connectionState })) })) }, null, 2));
  process.exitCode = 1;
} finally {
  for (const session of sessions.values()) session.leave();
  for (const source of resources.values()) for (const key of ['mic', 'screen', 'screenAudio','camera']) source[key].stop();
  setTimeout(() => process.exit(process.exitCode || 0), 100);
}
