// GambCord voice: browser-to-browser WebRTC, with authenticated WebSocket
// signaling. Audio/video never enter Firestore, D1, or this signaling channel.
// API references: developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation
// and developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia.

const MAX_SIGNAL_BYTES = 32768;
const MIC_BITRATE = 48000;
const SCREEN_BITRATE = 1200000;
const CAMERA_BITRATE = 800000;
const VOICE_PROTOCOL = 4;
const noop = () => {};

function runtime(overrides = {}) {
  return {
    RTCPeerConnection: globalThis.RTCPeerConnection,
    MediaStream: globalThis.MediaStream,
    WebSocket: globalThis.WebSocket,
    mediaDevices: globalThis.navigator?.mediaDevices,
    secureContext: globalThis.isSecureContext !== false,
    eventTarget: globalThis,
    now: () => Date.now(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    ...overrides
  };
}

export function getVoiceCapabilities(overrides = {}) {
  const p = runtime(overrides);
  const voice = Boolean(p.secureContext && p.RTCPeerConnection && p.MediaStream && p.WebSocket);
  return {
    voice,
    microphone: Boolean(p.secureContext && p.mediaDevices?.getUserMedia),
    camera: Boolean(p.secureContext && p.mediaDevices?.getUserMedia),
    screenShare: Boolean(p.secureContext && p.mediaDevices?.getDisplayMedia),
    reason: !p.secureContext ? 'Voice and screen sharing require HTTPS or localhost.'
      : !voice ? 'This browser does not support the WebRTC features GambCord needs.' : null
  };
}

function permissions(value) {
  return { speak: value?.speak === true, share: value?.share === true, camera: value?.camera === true, serverMuted: value?.serverMuted === true };
}
function stopStream(stream) {
  for (const track of stream?.getTracks?.() || []) { try { track.stop(); } catch {} }
}
function removeTracks(stream) {
  for (const track of stream?.getTracks?.() || []) stream.removeTrack(track);
}
function voiceError(message, code = 'voice_error') {
  const error = new Error(message); error.code = code; return error;
}
function mediaError(error, screen = false) {
  const action = screen ? 'Screen sharing' : 'Microphone access';
  if (error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError')
    return voiceError(screen ? 'Screen sharing was cancelled or blocked. Click Share screen to choose a screen again.'
      : 'Microphone access was denied. You are still listening. Allow microphone access in your browser, then click Unmute again.', 'media_permission_denied');
  if (error?.name === 'NotFoundError' || error?.name === 'DevicesNotFoundError')
    return voiceError('No microphone was found. Connect a microphone, then try Unmute again.', 'microphone_missing');
  if (error?.name === 'NotReadableError' || error?.name === 'TrackStartError')
    return voiceError(`${action} is unavailable. Check browser or operating system permissions and whether another app is using the device.`, 'media_unavailable');
  if (error?.name === 'InvalidStateError')
    return voiceError('Click Share screen while this browser tab is active to open the screen picker.', 'screen_activation_required');
  return voiceError(error?.message || `${action} could not start.`, 'media_unavailable');
}
function publicProfile(value, id) {
  return { ...(value || {}), id: value?.id || value?.uid || id, uid: value?.uid || value?.id || id };
}

/**
 * Constructor callbacks never own playback: keep audio/video elements in the UI
 * and set srcObject to the stable MediaStreams supplied in getState().
 * join() starts muted; setMuted(false) is the explicit microphone action.
 */
export class VoiceSession {
  constructor({ api, onChange = noop, onError = noop, platform = {} } = {}) {
    if (typeof api !== 'function') throw new TypeError('VoiceSession requires an authenticated api callback.');
    this.api = api; this.onChange = onChange; this.onError = onError; this.p = runtime(platform);
    this._generation = 0; this._captureGeneration = 0; this._micGeneration = 0; this._micIntent = 0; this._cameraGeneration = 0; this._blockedIds = new Set();
    this._timers = new Set(); this._peers = new Map(); this._socket = null; this._joining = null;
    this._pageHide = () => this.leave();
    this._reset();
  }

  _reset() {
    this.status = 'idle'; this.channelId = null; this.channelName = ''; this.selfId = null;
    this.connectionId = null; this.user = null; this.muted = true; this.deafened = false;
    this.sharing = false; this.cameraOn = false; this.permissions = { speak: false, share: false, camera: false, serverMuted: false };
    this.error = null; this.notice = null; this.maxPeers = 6; this.connectedAt = null;
    this.expiresAt = null; this.sessionEndsAt = null; this._iceServers = [];
    this._micStream = null; this._screenStream = null; this._micCapture = null; this._screenCapture = null; this._cameraStream = null; this._cameraCapture = null; this._cameraPending = false;
    this._micPending = null; this._screenPending = false; this._leasePending = false;
    this._mutedBeforeDeafen = true; this._renewAfterMs = 45000;
    this._leaseTimer = null; this._expiryTimer = null; this._pingTimer = null;
    this._joinTimer = null; this._lastPong = 0;
  }

  getState() {
    const active = this.status === 'joining' || this.status === 'connected';
    const localStream = this._micStream?.getTracks().length ? this._micStream : null;
    const localScreen = this.sharing ? this._screenStream : null;
    const localCamera = this.cameraOn ? this._cameraStream : null;
    const participants = [...this._peers.values()].map(peer => ({
      id: peer.id, profile: peer.profile, isSelf: false, muted: peer.muted,
      deafened: peer.deafened, sharing: peer.sharing, cameraOn: peer.cameraOn, permissions: { ...peer.permissions },
      connectionState: peer.connectionState,
      stream: peer.stream.getTracks().length ? peer.stream : null,
      screenStream: peer.sharing && peer.permissions.share && peer.screenStream.getVideoTracks().length ? peer.screenStream : null,
      cameraStream: peer.cameraOn && peer.permissions.camera && peer.cameraStream.getVideoTracks().length ? peer.cameraStream : null
    }));
    if (active && this.selfId) participants.unshift({
      id: this.selfId, profile: this.user, isSelf: true, muted: this.muted,
      deafened: this.deafened, sharing: this.sharing, cameraOn: this.cameraOn, permissions: { ...this.permissions },
      connectionState: this.status === 'connected' ? 'connected' : 'connecting',
      stream: localStream, screenStream: localScreen, cameraStream: localCamera
    });
    return {
      status: this.status, channelId: this.channelId, channelName: this.channelName,
      selfId: this.selfId, connectionId: this.connectionId, participants,
      localStream, localScreen, localCamera, cameraOn: this.cameraOn, muted: this.muted, deafened: this.deafened, sharing: this.sharing,
      permissions: { ...this.permissions }, error: this.error, notice: this.notice,
      maxPeers: this.maxPeers, connectedAt: this.connectedAt, expiresAt: this.expiresAt,
      sessionEndsAt: this.sessionEndsAt, capabilities: getVoiceCapabilities(this.p)
    };
  }

  _emit() { try { this.onChange(this.getState()); } catch (error) { console.error('Voice UI update failed', error); } }
  _notify(error) { try { this.onError(error); } catch {} }
  _timer(fn, delay) {
    const id = this.p.setTimeout(() => { this._timers.delete(id); fn(); }, Math.max(0, delay));
    this._timers.add(id); return id;
  }
  _clearTimer(id) { if (id !== null && id !== undefined) { this.p.clearTimeout(id); this._timers.delete(id); } }
  _isCurrent(generation) { return this._generation === generation; }

  async join({ channelId, channelName = '', user, muted = true } = {}) {
    const capabilities = getVoiceCapabilities(this.p);
    if (!capabilities.voice) { const error = voiceError(capabilities.reason, 'voice_unsupported'); this._notify(error); throw error; }
    const uid = user?.id || user?.uid;
    if (!channelId || !uid) throw voiceError('Choose a conversation and sign in before joining voice.', 'voice_invalid_room');
    this.leave();
    const generation = this._generation;
    this.status = 'joining'; this.channelId = channelId; this.channelName = channelName;
    this.selfId = uid; this.user = publicProfile(user, uid);
    this._micStream = new this.p.MediaStream(); this._screenStream = new this.p.MediaStream(); this._cameraStream = new this.p.MediaStream();
    this._emit();
    try {
      const ticket = await this.api(`/v1/channels/${encodeURIComponent(channelId)}/voice-ticket`, { method: 'POST', body: { protocolVersion: VOICE_PROTOCOL } });
      if (!this._isCurrent(generation)) return;
      if (ticket.protocolVersion !== VOICE_PROTOCOL) throw voiceError('The voice server needs the GambCord v4 update. Ask the owner to deploy the new backend.', 'voice_upgrade_required');
      this.permissions = permissions(ticket.permissions);
      this.maxPeers = Math.min(6, Math.max(2, Number(ticket.maxPeers) || 6));
      this._renewAfterMs = Math.max(10000, Math.min(45000, Number(ticket.renewAfterMs) || 45000));
      this._iceServers = Array.isArray(ticket.iceServers) ? ticket.iceServers : [];
      const address = new URL(ticket.wsUrl);
      const local = address.hostname === 'localhost' || address.hostname === '127.0.0.1' || address.hostname === '[::1]';
      if (!(address.protocol === 'wss:' || (address.protocol === 'ws:' && local)) || address.username || address.password || typeof ticket.ticket !== 'string')
        throw voiceError('The voice server returned an invalid connection address.', 'voice_bad_ticket');
      address.searchParams.set('ticket', ticket.ticket);
      const joined = new Promise((resolve, reject) => { this._joining = { resolve, reject }; });
      // Attach a handler before constructing WebSocket so synchronous setup errors
      // cannot leave an unobserved rejected promise during cleanup.
      joined.catch(noop);
      const socket = new this.p.WebSocket(address.toString());
      this._socket = socket;
      this.p.eventTarget?.addEventListener?.('pagehide', this._pageHide);
      socket.onmessage = event => {
        if (!this._isCurrent(generation)) return;
        this._receive(event.data, generation).catch(error => this._failSession(error));
      };
      socket.onclose = event => {
        if (!this._isCurrent(generation)) return;
        const messages = {
          4000: 'Your voice session expired. Join again to continue.',
          4001: 'The voice connection ticket expired. Join again.',
          4003: 'Your access to this voice room changed. The call has ended.',
          4008: 'The voice signaling rate limit was reached. Wait a moment before joining again.',
          4009: 'You already have a voice connection in this room on another tab or device.',
          4013: 'This voice room is full or the voice service is temporarily unavailable.'
        };
        this._failSession(voiceError(messages[event.code] || 'The voice connection closed. Your microphone and screen sharing have stopped. Join again to reconnect.', 'voice_disconnected'));
      };
      socket.onerror = () => {
        if (this._isCurrent(generation)) this._failSession(voiceError('Could not connect to the voice server. Check your connection and the backend voice setup.', 'voice_connection_failed'));
      };
      this._joinTimer = this._timer(() => this._failSession(voiceError('The voice server did not respond. Try joining again.', 'voice_connection_timeout')), 20000);
      await joined;
      if (this._isCurrent(generation) && muted === false && this.permissions.speak) await this.setMuted(false);
    } catch (error) {
      if (!this._isCurrent(generation)) { if (error?.voiceSessionFailure) throw error; return; }
      // A denied microphone after welcome leaves the user connected and listening.
      if (this.status === 'connected') throw error;
      this._failSession(error); throw error;
    }
  }

  leave() {
    this._cleanup(); this._reset(); this._emit();
  }

  _cleanup(error = null) {
    this._generation++; this._captureGeneration++; this._micGeneration++; this._micIntent++; this._cameraGeneration++;
    for (const timer of this._timers) this.p.clearTimeout(timer);
    this._timers.clear();
    this.p.eventTarget?.removeEventListener?.('pagehide', this._pageHide);
    const joining = this._joining; this._joining = null;
    if (joining) error ? joining.reject(error) : joining.resolve();
    const socket = this._socket; this._socket = null;
    if (socket) { socket.onmessage = null; socket.onclose = null; socket.onerror = null; try { socket.close(1000, 'Left voice'); } catch {} }
    for (const peer of this._peers.values()) this._closePeer(peer);
    this._peers.clear();
    stopStream(this._micCapture); stopStream(this._screenCapture); stopStream(this._cameraCapture);
    stopStream(this._micStream); stopStream(this._screenStream); stopStream(this._cameraStream);
  }

  _failSession(error) {
    if (this.status === 'idle' || this.status === 'error') return;
    const failure = error instanceof Error ? error : voiceError(String(error));
    failure.voiceSessionFailure = true;
    const roomName = this.channelName;
    this._cleanup(failure); this._reset(); this.status = 'error'; this.channelName = roomName;
    this.error = failure.message; this._emit(); this._notify(failure);
  }

  _assertConnected() {
    if (this.status !== 'connected') throw voiceError('Join a voice room first.', 'voice_not_connected');
    if (this.expiresAt && this.p.now() >= this.expiresAt) {
      const error = voiceError('Your voice permission lease expired. Join again to continue.', 'voice_lease_expired');
      this._failSession(error); throw error;
    }
  }

  _send(payload) {
    if (!this._socket || this._socket.readyState !== 1) return false;
    const data = JSON.stringify(payload);
    if (data.length > MAX_SIGNAL_BYTES || this._socket.bufferedAmount > 262144) {
      this._failSession(voiceError('The voice connection could not keep up. Join again when your connection is stable.', 'voice_backpressure')); return false;
    }
    try { this._socket.send(data); return true; } catch { return false; }
  }
  _sendState() { this._send({ type: 'state', muted: this.muted, deafened: this.deafened, sharing: this.sharing, cameraOn: this.cameraOn }); }

  async _receive(raw, generation) {
    if (typeof raw !== 'string' || raw.length > MAX_SIGNAL_BYTES) throw voiceError('The voice server sent an invalid packet.', 'voice_protocol_error');
    let data; try { data = JSON.parse(raw); } catch { throw voiceError('The voice server sent an invalid packet.', 'voice_protocol_error'); }
    if (data.type === 'welcome') {
      if (data.protocolVersion !== VOICE_PROTOCOL) throw voiceError('GambCord voice was updated. Refresh this page and rejoin.', 'voice_upgrade_required');
      if (this.status !== 'joining' || data.selfId !== this.selfId || typeof data.connectionId !== 'string') throw voiceError('The voice session identity did not match.', 'voice_protocol_error');
      this.connectionId = data.connectionId; this.permissions = permissions(data.permissions);
      this.maxPeers = Math.min(this.maxPeers, Number(data.maxPeers) || this.maxPeers);
      this._applyExpiry(data); this._lastPong = this.p.now();
      this.status = 'connected'; this.connectedAt = this.p.now();
      this._clearTimer(this._joinTimer); this._joinTimer = null;
      for (const peer of data.peers || []) this._ensurePeer(peer);
      this._sendState(); this._scheduleLease(); this._schedulePing();
      const joining = this._joining; this._joining = null; joining?.resolve(); this._emit(); return;
    }
    if (data.type === 'error') {
      // ICE is intentionally batched. A batch already in flight can reach the
      // server just after its recipient leaves; the authoritative peer-left
      // event removes that one peer without ending everyone else's call.
      if (['voice_peer_missing','voice_peer_blocked'].includes(data.code)) return;
      if (data.code === 'voice_server_muted') {
        await this._setPermissions({ ...this.permissions, speak: false, serverMuted: true });
        const peer = this._peers.get(data.peerId);
        if (peer && data.negotiationId) await this._recoverMutedNegotiation(peer,data);
        this.notice = data.message; this._emit(); return;
      }
      throw voiceError(data.message || 'The voice server rejected this operation.', data.code || 'voice_server_error');
    }
    if (data.type === 'pong') { this._lastPong = this.p.now(); return; }
    if (this.status !== 'connected') return;
    this._assertConnected();
    if (data.type === 'peer-joined') { this._ensurePeer(data.peer); this._emit(); }
    else if (data.type === 'peer-left') {
      const peer = this._peers.get(data.peerId);
      if (peer) { this._closePeer(peer); this._peers.delete(peer.id); this._emit(); }
    } else if (data.type === 'peer-state' || data.type === 'peer-permissions') {
      const peer = this._peers.get(data.peerId);
      if (peer) {
        if (data.permissions) peer.permissions = permissions(data.permissions);
        for (const key of ['muted', 'deafened', 'sharing', 'cameraOn']) if (typeof data[key] === 'boolean') peer[key] = data[key];
        if (!peer.permissions.speak) peer.muted = true;
        if (!peer.permissions.share) peer.sharing = false;
        if (!peer.permissions.camera) peer.cameraOn = false;
        this._applyRemoteAudio(peer); this._emit();
      }
    } else if (data.type === 'permissions') {
      await this._setPermissions(data.permissions); if (!this._isCurrent(generation)) return; this._emit();
    } else if (data.type === 'signal') {
      const peer = this._peers.get(data.from);
      if (!peer) return; // No peer can create membership by sending an SDP packet.
      peer.signalQueue = peer.signalQueue.then(() => this._applySignal(peer, data)).catch(error => {
        if (!this._isCurrent(generation) || peer.closed) return;
        this._peerFailed(peer, error);
      });
      await peer.signalQueue;
    }
  }

  _applyExpiry(data) {
    const expiresAt = Number(data.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= this.p.now()) throw voiceError('The voice permission lease has expired.', 'voice_lease_expired');
    this.expiresAt = expiresAt;
    if (Number.isFinite(Number(data.sessionEndsAt))) this.sessionEndsAt = Number(data.sessionEndsAt);
    this._clearTimer(this._expiryTimer);
    this._expiryTimer = this._timer(() => this._failSession(voiceError('Your voice session expired. Join again to continue.', 'voice_lease_expired')), expiresAt - this.p.now());
  }
  _scheduleLease() {
    this._clearTimer(this._leaseTimer);
    const generation = this._generation;
    this._leaseTimer = this._timer(async () => {
      if (!this._isCurrent(generation) || this.status !== 'connected' || this._leasePending) return;
      this._leasePending = true;
      try {
        const data = await this.api(`/v1/channels/${encodeURIComponent(this.channelId)}/voice-lease`, { method: 'POST', body: { connectionId: this.connectionId, protocolVersion: VOICE_PROTOCOL } });
        if (!this._isCurrent(generation)) return;
        this._applyExpiry(data); await this._setPermissions(data.permissions);
        if (!this._isCurrent(generation)) return;
        this._leasePending = false; this._scheduleLease(); this._emit();
      } catch (error) { if (this._isCurrent(generation)) this._failSession(voiceError(error.message || 'Voice permissions could not be renewed. Join again.', error.code || 'voice_lease_failed')); }
    }, this._renewAfterMs);
  }
  _schedulePing() {
    this._clearTimer(this._pingTimer);
    this._pingTimer = this._timer(() => {
      if (this.status !== 'connected') return;
      if (this.p.now() - this._lastPong > 65000) { this._failSession(voiceError('The voice server is no longer reachable. Your microphone and screen sharing have stopped.', 'voice_connection_lost')); return; }
      this._send({ type: 'ping' }); this._schedulePing();
    }, 25000);
  }

  async _setPermissions(value) {
    const wasServerMuted = this.permissions.serverMuted; const next = permissions(value); this.permissions = next;
    if (!next.speak) {
      this.muted = true; this._micGeneration++; stopStream(this._micCapture); this._micCapture = null;
      removeTracks(this._micStream);
    }
    if (!next.share && (this.sharing || this._screenPending)) await this.stopScreenShare();
    if (!next.camera && (this.cameraOn || this._cameraPending)) await this.stopCamera();
    if (!next.speak) for (const track of this._screenStream?.getAudioTracks() || []) { track.enabled=false; track.stop(); this._screenStream.removeTrack(track); }
    this.notice = next.serverMuted ? 'A moderator has server-muted you. You can listen, use your camera, or share screen video; outgoing audio is disabled.' : (wasServerMuted ? null : this.notice);
    for (const peer of this._peers.values()) {
      this._configureTransceivers(peer);
      await this._syncPeerTracks(peer);
    }
    this._sendState();
  }

  async setMuted(value) {
    const generation = this._generation, intent = ++this._micIntent;
    try {
      this._assertConnected();
      if (value) {
        this._micGeneration++; this._micPending = null;
        this.muted = true;
        for (const track of this._micStream.getAudioTracks()) track.enabled = false;
        this._sendState(); this._emit(); return;
      }
      if (!this.permissions.speak) throw voiceError(this.permissions.serverMuted ? 'A moderator has server-muted you. Only a moderator can remove this mute.' : 'You can listen here, but your role cannot use the microphone in this channel.', 'voice_cannot_speak');
      if (!getVoiceCapabilities(this.p).microphone) throw voiceError('This browser cannot access a microphone. You can still listen.', 'microphone_unsupported');
      if (!this._micStream.getAudioTracks().some(track => track.readyState === 'live')) await this._requestMicrophone();
      if (!this._isCurrent(generation) || intent !== this._micIntent || this.status !== 'connected' || !this.permissions.speak) return;
      if (!this._micStream.getAudioTracks().some(track => track.readyState === 'live')) return;
      this.deafened = false; this.muted = false; this.notice = null;
      for (const track of this._micStream.getAudioTracks()) track.enabled = true;
      for (const peer of this._peers.values()) this._applyRemoteAudio(peer);
      this._sendState(); this._emit();
    } catch (original) {
      if ((!this._isCurrent(generation) || intent !== this._micIntent) && !original?.voiceSessionFailure) return;
      const error = original?.code ? original : mediaError(original);
      this.notice = error.message; this._emit(); this._notify(error); throw error;
    }
  }

  async _requestMicrophone() {
    if (this._micPending) return this._micPending;
    const generation = this._generation, operation = ++this._micGeneration;
    // Called before the first await in setMuted(false): permission request stays
    // attached to the user's explicit microphone action.
    const capture = this.p.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    const pending = (async () => {
      const stream = await capture;
      if (!this._isCurrent(generation) || operation !== this._micGeneration || !this.permissions.speak) { stopStream(stream); return; }
      const track = stream.getAudioTracks()[0];
      if (!track) { stopStream(stream); throw voiceError('No microphone audio track was provided.', 'microphone_missing'); }
      track.enabled = false;
      stopStream(this._micCapture); this._micCapture = stream; removeTracks(this._micStream); this._micStream.addTrack(track);
      track.addEventListener?.('ended', () => {
        if (!this._isCurrent(generation) || this._micCapture !== stream) return;
        this.muted = true; removeTracks(this._micStream); this._sendState(); this._emit();
      }, { once: true });
      await Promise.all([...this._peers.values()].map(peer => this._syncPeerTracks(peer)));
    })();
    this._micPending = pending;
    try { await pending; } finally { if (this._micPending === pending) this._micPending = null; }
  }

  setDeafened(value) {
    this._assertConnected();
    this._micIntent++; this._micGeneration++; this._micPending = null;
    const next = Boolean(value);
    if (next === this.deafened) return;
    if (next) { this._mutedBeforeDeafen = this.muted; this.muted = true; }
    else this.muted = this._mutedBeforeDeafen || !this.permissions.speak || !this._micStream.getAudioTracks().some(track => track.readyState === 'live');
    this.deafened = next;
    for (const track of this._micStream.getAudioTracks()) track.enabled = !this.muted;
    for (const peer of this._peers.values()) this._applyRemoteAudio(peer);
    this._sendState(); this._emit();
  }

  async startScreenShare() {
    const generation = this._generation;
    try {
      this._assertConnected();
      if (!this.permissions.share) throw voiceError('Your role cannot share a screen in this channel.', 'voice_cannot_share');
      if (!getVoiceCapabilities(this.p).screenShare) throw voiceError('Screen sharing is unavailable in this browser. Use a supported desktop browser over HTTPS.', 'screen_unsupported');
      if (this.sharing || this._screenPending) return;
      const operation = ++this._captureGeneration;
      this._screenPending = true;
      // IMPORTANT: no awaited network request or Promise before the screen picker.
      const capture = this.p.mediaDevices.getDisplayMedia({ video: { width: 1280, height: 720, frameRate: 15 }, audio: this.permissions.speak });
      let stream;
      try { stream = await capture; } finally { if (operation === this._captureGeneration) this._screenPending = false; }
      if (!this._isCurrent(generation) || operation !== this._captureGeneration || !this.permissions.share || this.status !== 'connected') { stopStream(stream); return; }
      const video = stream.getVideoTracks()[0];
      if (!video) { stopStream(stream); throw voiceError('The browser did not provide a screen video track.', 'screen_unavailable'); }
      video.contentHint = 'detail';
      this._screenCapture = stream; removeTracks(this._screenStream);
      this._screenStream.addTrack(video);
      const audio = stream.getAudioTracks()[0];
      if (audio && this.permissions.speak) this._screenStream.addTrack(audio);
      else if (audio) { audio.enabled=false; audio.stop(); }
      this.sharing = true; this.notice = null;
      video.addEventListener?.('ended', () => {
        if (this._isCurrent(generation) && this._screenCapture === stream) this.stopScreenShare().catch(noop);
      }, { once: true });
      this._sendState(); this._emit();
      await Promise.all([...this._peers.values()].map(peer => this._syncPeerTracks(peer)));
    } catch (original) {
      if (!this._isCurrent(generation) && !original?.voiceSessionFailure) return;
      this._screenPending = false;
      const error = original?.code ? original : mediaError(original, true);
      this.notice = error.message; this._emit(); this._notify(error); throw error;
    }
  }

  async stopScreenShare() {
    this._captureGeneration++; this._screenPending = false;
    this.sharing = false; const stream = this._screenCapture; this._screenCapture = null;
    stopStream(stream); removeTracks(this._screenStream);
    this._sendState(); this._emit();
    await Promise.all([...this._peers.values()].map(peer => this._syncPeerTracks(peer)));
  }

  async startCamera() {
    const generation = this._generation; let operation = null;
    try {
      this._assertConnected();
      if (!this.permissions.camera) throw voiceError('Your channel role cannot use a camera here.', 'camera_not_allowed');
      if (!getVoiceCapabilities(this.p).camera) throw voiceError('Camera access is unavailable in this browser. Use HTTPS and check browser permissions.', 'camera_unsupported');
      if (this.cameraOn || this._cameraPending) return;
      operation = ++this._cameraGeneration; this._cameraPending = true;
      // This request stays directly attached to the camera-button gesture.
      const capture = this.p.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 }, frameRate: { ideal: 15, max: 15 }, facingMode: 'user' } });
      let stream;
      try { stream = await capture; } finally { if (operation === this._cameraGeneration) this._cameraPending = false; }
      if (!this._isCurrent(generation) || operation !== this._cameraGeneration || !this.permissions.camera || this.status !== 'connected') { stopStream(stream); return; }
      const track = stream.getVideoTracks()[0];
      if (!track) { stopStream(stream); throw voiceError('The browser did not provide a camera video track.', 'camera_missing'); }
      track.contentHint = 'motion'; this._cameraCapture = stream;
      removeTracks(this._cameraStream); this._cameraStream.addTrack(track);
      this.cameraOn = true; this.notice = null;
      track.addEventListener?.('ended', () => { if (this._isCurrent(generation) && this._cameraCapture === stream) this.stopCamera().catch(noop); }, { once: true });
      this._sendState(); this._emit();
      await Promise.all([...this._peers.values()].map(peer => this._syncPeerTracks(peer)));
    } catch (original) {
      if ((!this._isCurrent(generation) || (operation !== null && operation !== this._cameraGeneration)) && !original?.voiceSessionFailure) return;
      this._cameraPending = false;
      const message = ['NotAllowedError','PermissionDeniedError'].includes(original?.name) ? 'Camera access was denied. Allow this site to use your camera, then try again.'
        : ['NotFoundError','DevicesNotFoundError'].includes(original?.name) ? 'No camera was found. Connect a camera, then try again.'
        : 'The camera could not start. Check your browser and operating system camera permissions.';
      const error = original?.code ? original : voiceError(message, 'camera_unavailable');
      this.notice = error.message; this._emit(); this._notify(error); throw error;
    }
  }

  async stopCamera() {
    this._cameraGeneration++; this._cameraPending = false; this.cameraOn = false;
    const stream = this._cameraCapture; this._cameraCapture = null;
    stopStream(stream); removeTracks(this._cameraStream);
    this._sendState(); this._emit();
    await Promise.all([...this._peers.values()].map(peer => this._syncPeerTracks(peer)));
  }

  setBlockedUsers(ids = []) {
    this._blockedIds = new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []);
    for (const [id, peer] of this._peers) if (this._blockedIds.has(id)) { this._closePeer(peer); this._peers.delete(id); }
    this._emit();
  }

  _ensurePeer(descriptor) {
    if (!descriptor || typeof descriptor.id !== 'string' || descriptor.id === this.selfId || this._blockedIds.has(descriptor.id)) return null;
    if (this._peers.has(descriptor.id)) return this._peers.get(descriptor.id);
    if (this._peers.size >= this.maxPeers - 1) throw voiceError('The voice server exceeded this room’s participant limit.', 'voice_protocol_error');
    const pc = new this.p.RTCPeerConnection({ iceServers: this._iceServers, bundlePolicy: 'max-bundle' });
    const peer = {
      id: descriptor.id, profile: publicProfile(descriptor.profile, descriptor.id),
      permissions: permissions(descriptor.permissions), muted: descriptor.muted !== false,
      deafened: descriptor.deafened === true, sharing: descriptor.sharing === true, cameraOn: descriptor.cameraOn === true,
      stream: new this.p.MediaStream(), screenStream: new this.p.MediaStream(), cameraStream: new this.p.MediaStream(),
      pc, transceivers: [], connectionState: 'connecting', closed: false,
      // Code-unit ordering is identical in every browser locale, so exactly
      // one peer is polite even if the users have different language settings.
      polite: this.selfId > descriptor.id,
      initialOfferer: this.selfId < descriptor.id, hasNegotiated: false,
      makingOffer: false, ignoreOffer: false, settingRemoteAnswer: false,
      candidates: [], outgoingCandidates: [], candidateTimer: null,
      connectionTimer: null, negotiationSequence:0, lastNegotiationId:null, signalQueue: Promise.resolve(), trackQueue: Promise.resolve(), failedNotice: false
    };
    this._peers.set(peer.id, peer);
    const generation = this._generation;
    pc.onicecandidate = event => {
      if (!event.candidate || peer.closed || !this._isCurrent(generation)) return;
      const candidate = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
      peer.outgoingCandidates.push(candidate);
      if (peer.outgoingCandidates.length >= 16) this._flushCandidates(peer);
      else if (!peer.candidateTimer) peer.candidateTimer = this._timer(() => this._flushCandidates(peer), 100);
    };
    pc.onnegotiationneeded = async () => {
      if (peer.closed || !this._isCurrent(generation)) return;
      if (!peer.initialOfferer && !peer.hasNegotiated) return;
      if (peer.makingOffer || peer.recoveringMuted || pc.signalingState !== 'stable') return;
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        if (peer.closed || !this._isCurrent(generation)) return;
        this._sendDescription(peer);
      } catch (error) { if (!peer.closed && this._isCurrent(generation)) this._peerFailed(peer, error); }
      finally { peer.makingOffer = false; }
    };
    pc.ontrack = event => {
      if (peer.closed || !this._isCurrent(generation)) return;
      const index = pc.getTransceivers().indexOf(event.transceiver);
      if (index < 0 || index > 3) { event.track.enabled = false; return; }
      const stream = index === 0 ? peer.stream : index === 3 ? peer.cameraStream : peer.screenStream;
      if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
      event.track.addEventListener?.('ended', () => { stream.removeTrack(event.track); if (!peer.closed) this._emit(); }, { once: true });
      event.track.addEventListener?.('unmute', () => { if (!peer.closed) this._emit(); });
      this._applyRemoteAudio(peer); this._emit();
    };
    pc.onconnectionstatechange = () => {
      if (peer.closed || !this._isCurrent(generation)) return;
      peer.connectionState = pc.connectionState;
      if (pc.connectionState === 'connected') { this._clearTimer(peer.connectionTimer); peer.connectionTimer = null; }
      if (pc.connectionState === 'failed') this._peerFailed(peer);
      else this._emit();
    };
    // Only the deterministic initial offerer creates transceivers. WebRTC does
    // NOT reuse unassociated addTransceiver() entries when applying an offer:
    // doing this at both ends creates eight m-lines and breaks slot mapping.
    // The answerer adopts the four browser-created entries after receiving SDP.
    // See the RTP media API introduction at https://www.w3.org/TR/webrtc/.
    if (peer.initialOfferer) peer.transceivers = [
      pc.addTransceiver('audio', { direction: this.permissions.speak ? 'sendrecv' : 'recvonly', streams: [this._micStream] }),
      pc.addTransceiver('video', { direction: this.permissions.share ? 'sendrecv' : 'recvonly', streams: [this._screenStream] }),
      pc.addTransceiver('audio', { direction: this.permissions.share && this.permissions.speak ? 'sendrecv' : 'recvonly', streams: [this._screenStream] }),
      pc.addTransceiver('video', { direction: this.permissions.camera ? 'sendrecv' : 'recvonly', streams: [this._cameraStream] })
    ];
    this._syncPeerTracks(peer).catch(error => this._peerFailed(peer, error));
    peer.connectionTimer = this._timer(() => {
      if (!peer.closed && pc.connectionState !== 'connected') this._peerFailed(peer);
    }, 25000);
    return peer;
  }

  _configureTransceivers(peer) {
    if (peer.transceivers.length !== 4) return;
    peer.transceivers[0].direction = this.permissions.speak ? 'sendrecv' : 'recvonly';
    peer.transceivers[1].direction = this.permissions.share ? 'sendrecv' : 'recvonly';
    peer.transceivers[2].direction = this.permissions.share && this.permissions.speak ? 'sendrecv' : 'recvonly';
    peer.transceivers[3].direction = this.permissions.camera ? 'sendrecv' : 'recvonly';
  }

  _adoptTransceivers(peer) {
    const transceivers = peer.pc.getTransceivers();
    if (transceivers.length !== 4 || transceivers[0].receiver.track.kind !== 'audio' || transceivers[1].receiver.track.kind !== 'video' || transceivers[2].receiver.track.kind !== 'audio' || transceivers[3].receiver.track.kind !== 'video')
      throw voiceError('The peer offered an unsupported voice media layout.', 'voice_bad_signal');
    peer.transceivers = transceivers;
    this._configureTransceivers(peer);
    for (let i = 0; i < 4; i++) peer.transceivers[i].sender.setStreams?.(i === 0 ? this._micStream : i === 3 ? this._cameraStream : this._screenStream);
  }

  async _syncPeerTracks(peer) {
    // Rapid mute/share/permission changes cannot let an older replaceTrack()
    // completion restore a track after a newer stop operation.
    peer.trackQueue = peer.trackQueue.catch(noop).then(() => this._replacePeerTracks(peer));
    return peer.trackQueue;
  }

  async _replacePeerTracks(peer) {
    if (peer.closed || peer.transceivers.length !== 4) return;
    const tracks = [
      this.permissions.speak ? this._micStream?.getAudioTracks()[0] || null : null,
      this.permissions.share && this.sharing ? this._screenStream?.getVideoTracks()[0] || null : null,
      this.permissions.share && this.permissions.speak && this.sharing ? this._screenStream?.getAudioTracks()[0] || null : null,
      this.permissions.camera && this.cameraOn ? this._cameraStream?.getVideoTracks()[0] || null : null
    ];
    for (let i = 0; i < 4; i++) {
      if (peer.closed) return;
      const sender = peer.transceivers[i].sender;
      if (sender.track !== tracks[i]) await sender.replaceTrack(tracks[i]);
      try {
        const params = sender.getParameters();
        if (!params.encodings?.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = i === 1 ? SCREEN_BITRATE : i === 3 ? CAMERA_BITRATE : i === 0 ? MIC_BITRATE : 64000;
        if (i === 1 || i === 3) params.encodings[0].maxFramerate = 15;
        await sender.setParameters(params);
      } catch { /* Some browsers allow encoding parameters only after negotiation. */ }
    }
  }

  _sendDescription(peer) {
    const description = peer.pc.localDescription;
    peer.lastNegotiationId = `${this._generation}-${++peer.negotiationSequence}`;
    this._send({type:'signal',to:peer.id,negotiationId:peer.lastNegotiationId,description:{type:description.type,sdp:description.sdp}});
  }

  async _recoverMutedNegotiation(peer, rejected) {
    // A mute can overtake an offer already on the network. Keep the participant
    // listening and retry that exact exchange with both audio slots receive-only.
    peer.recoveringMuted = true;
    peer.signalQueue = peer.signalQueue.then(async () => {
      const pc = peer.pc;
      if (peer.closed || peer.lastNegotiationId !== rejected.negotiationId) return;
      if (rejected.descriptionType === 'offer' && pc.signalingState === 'have-local-offer') await pc.setLocalDescription({type:'rollback'});
      else if (rejected.descriptionType === 'answer' && pc.signalingState === 'stable' && pc.remoteDescription?.type === 'offer') await pc.setRemoteDescription(pc.remoteDescription);
      else return;
      this._configureTransceivers(peer); await this._syncPeerTracks(peer);
      if (peer.closed) return;
      await pc.setLocalDescription(); if (!peer.closed) this._sendDescription(peer);
    }).catch(error => { if (!peer.closed) this._peerFailed(peer,error); }).finally(()=>{peer.recoveringMuted=false;});
    return peer.signalQueue;
  }

  _flushCandidates(peer) {
    this._clearTimer(peer.candidateTimer); peer.candidateTimer = null;
    if (peer.closed) return;
    while (peer.outgoingCandidates.length) this._send({ type: 'signal', to: peer.id, candidates: peer.outgoingCandidates.splice(0, 16) });
  }

  async _applySignal(peer, data) {
    if (peer.closed) return;
    const pc = peer.pc;
    if (data.description) {
      const description = data.description;
      if (!['offer', 'answer'].includes(description.type) || typeof description.sdp !== 'string') throw voiceError('Invalid voice negotiation data.', 'voice_bad_signal');
      // A compliant answerer never offers first. Ignore an out-of-order initial
      // offer rather than allowing it to append duplicate unassociated slots.
      if (description.type === 'offer' && peer.initialOfferer && !peer.hasNegotiated) { peer.ignoreOffer = true; return; }
      const ready = !peer.makingOffer && (pc.signalingState === 'stable' || peer.settingRemoteAnswer);
      const collision = description.type === 'offer' && !ready;
      peer.ignoreOffer = !peer.polite && collision;
      if (peer.ignoreOffer) return;
      peer.settingRemoteAnswer = description.type === 'answer';
      try { await pc.setRemoteDescription(description); } finally { peer.settingRemoteAnswer = false; }
      if (peer.closed) return;
      if (!peer.transceivers.length) this._adoptTransceivers(peer);
      for (const candidate of peer.candidates.splice(0)) await pc.addIceCandidate(candidate);
      if (description.type === 'offer') {
        await this._syncPeerTracks(peer);
        await pc.setLocalDescription();
        if (peer.closed) return;
        peer.hasNegotiated = true;
        this._sendDescription(peer);
      } else peer.hasNegotiated = true;
      await this._syncPeerTracks(peer);
    }
    if (Array.isArray(data.candidates)) {
      if (data.candidates.length > 16 || peer.ignoreOffer) return;
      for (const candidate of data.candidates) {
        if (pc.remoteDescription) await pc.addIceCandidate(candidate);
        else if (peer.candidates.length < 128) peer.candidates.push(candidate);
        else throw voiceError('Too many queued voice connection candidates.', 'voice_bad_signal');
      }
    }
  }

  _applyRemoteAudio(peer) {
    for (const track of peer.stream.getAudioTracks()) track.enabled = !this.deafened && peer.permissions.speak && !peer.muted;
    for (const track of peer.screenStream.getTracks()) track.enabled = peer.permissions.share && peer.sharing && (track.kind === 'video' || (peer.permissions.speak && !this.deafened));
    for (const track of peer.cameraStream.getVideoTracks()) track.enabled = peer.permissions.camera && peer.cameraOn;
  }

  _peerFailed(peer, error = null) {
    if (peer.closed) return;
    peer.connectionState = 'failed';
    if (!peer.failedNotice) {
      peer.failedNotice = true;
      this.notice = `Could not establish media with ${peer.profile.displayName || 'a participant'}. Some networks require a TURN relay; ask the server owner to check voice setup.`;
      const failure = voiceError(this.notice, 'voice_peer_failed'); if (error) failure.cause = error;
      this._notify(failure);
    }
    this._emit();
  }

  _closePeer(peer) {
    peer.closed = true; this._clearTimer(peer.candidateTimer); this._clearTimer(peer.connectionTimer);
    peer.pc.onicecandidate = null; peer.pc.onnegotiationneeded = null; peer.pc.ontrack = null; peer.pc.onconnectionstatechange = null;
    try { peer.pc.close(); } catch {}
    stopStream(peer.stream); stopStream(peer.screenStream); stopStream(peer.cameraStream);
    peer.candidates.length = 0; peer.outgoingCandidates.length = 0;
  }
}
