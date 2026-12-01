# GambCord v3 voice API (historical)

**For the current implementation, use [API-V4.md](API-V4.md).** Version 4 replaces this document’s three-media-slot protocol with four slots, requires `protocolVersion: 4`, and limits server calls to dedicated voice channels. The details below describe v3 only.

Version 3 retains the existing `/v1` chat, social, and moderation routes documented in [API-V2.md](API-V2.md). The application version reported by `/health` is `3.0.0`; the REST route prefix is intentionally unchanged.

Voice lives in `backend/src/voice.js` and `web/voice.js`. No Firestore collections or D1 media tables are added. A server has one SQLite Durable Object, with isolated rooms for its channels; each DM has its own object. The object uses the WebSocket Hibernation API and compact serialized connection attachments, sleeping between events when eligible.

## REST entry points

All calls below require the same verified Firebase bearer token and allowed website origin as the existing API. Tickets and renewals pass through the API/D1 quota reservations. A user must be a current channel member; server timeouts deny voice access.

| Endpoint | Request | Response |
| --- | --- | --- |
| `POST /v1/channels/:id/voice-ticket` | `{}` | `{ticket, wsUrl, expiresAt, iceServers, relayAvailable, permissions, maxPeers, renewAfterMs}` |
| `POST /v1/channels/:id/voice-lease` | `{connectionId}` | `{permissions, expiresAt, sessionEndsAt}` |

`permissions` is `{speak: boolean, share: boolean}`. Speaking requires `sendMessages`; sharing requires both `sendMessages` and `embedLinks`. `viewChannel` is required to join. DM room capacity is 2; server channel capacity is 6.

The ticket is valid for 30 seconds and can be used once. Append it to the returned opaque `wsUrl` as the `ticket` query parameter. Do not construct the object identifier yourself, reuse tickets, or put a Firebase bearer token in a URL. Only `wss:` is accepted by the public client, except `ws:` on local development hosts.

The Worker accepts a WebSocket upgrade only from an explicitly allowed, nonempty `Origin`. Ticket consumption binds the connection to its stored identity, channel, and current authorization. Unused/invalid tickets cannot create memberships or skip access checks. A single account can have only one active voice connection within the same server object.

## WebSocket messages

### Server to client

```json
{
  "type": "welcome",
  "selfId": "firebase-user-id",
  "connectionId": "session-uuid",
  "peers": [],
  "permissions": { "speak": true, "share": true },
  "maxPeers": 6,
  "expiresAt": 1796079690000,
  "sessionEndsAt": 1796082900000
}
```

The numeric timestamps above are illustrative epoch milliseconds. `peers` contains other participants only. Each peer descriptor contains `id`, its public `profile`, authoritative `permissions`, and `muted`, `deafened`, and `sharing` booleans. It never includes an email or Firebase bearer token.

Other messages are:

| Type | Fields and purpose |
| --- | --- |
| `peer-joined` | `{peer}` adds a participant in the same channel. |
| `peer-left` | `{peerId, reason?}` removes that participant and its peer connection. |
| `peer-state` | `{peerId, muted, deafened, sharing, permissions}` updates public call state. |
| `peer-permissions` | `{peerId, permissions}` updates receiver-side media suppression. |
| `permissions` | `{permissions}` updates this connection's permissions. |
| `signal` | `{from, description}` or `{from, candidates}` forwards a validated signal within the same room. |
| `pong` | Answers a fixed JSON ping through the same bounded message handler. Pings also count toward the per-connection limiter. |
| `error` | `{code, message}` describes a failure. `voice_peer_missing` is a benign departure race and must not end the remaining room's call. |

### Client to server

```json
{ "type": "state", "muted": true, "deafened": false, "sharing": false }
```

```json
{ "type": "signal", "to": "other-user-id", "description": { "type": "offer", "sdp": "v=0\r\n..." } }
```

```json
{ "type": "signal", "to": "other-user-id", "candidates": [{ "candidate": "candidate:...", "sdpMid": "0", "sdpMLineIndex": 0 }] }
```

```json
{ "type": "ping" }
```

The server derives `from` from the authenticated socket. Client-supplied sender identifiers cannot impersonate a peer. A recipient must already be connected to the same channel.

## Media negotiation

The protocol uses three transceivers in this order: microphone audio, screen video, and screen-capture audio. The backend accepts only offers/answers with those three media sections and checks outgoing media directions against the sender's permissions. ICE candidates are bounded and may be batched up to 16 at a time.

The lower user ID in JavaScript code-unit order is the initial offerer. It creates the three transceivers. The initial answerer adopts the browser-created transceivers after applying that offer, then attaches its streams and sets permission-appropriate directions before answering. Precreating matching transceivers independently at both ends is not equivalent and can produce extra media sections. Later renegotiations use the polite/impolite perfect-negotiation pattern.

Remote media is mapped by the associated transceiver slot, not by a user-controlled stream label. Standard clients suppress incoming media when the server-provided peer permissions prohibit it. Muting/deafening disable the corresponding media tracks in addition to updating the interface.

## Bounds and revocation

| Limit | Value |
| --- | --- |
| Pending ticket lifetime | 30 seconds, single use |
| Lease renewal interval / expiry | 45 seconds / at most 90 seconds |
| Call session duration | 55 minutes |
| Room capacity | 6 server-channel participants; 2 DM participants |
| Ticket issuance per user per object | At least 3 seconds apart, 10/minute, 30/UTC day |
| Pending tickets / daily tracked identities per object | 128 / 128 |
| Received signaling packet | 32 KiB |
| SDP payload | 24 KiB |
| ICE candidate batch / candidate text | 16 / 2,048 characters |
| Signaling messages per connection | 120/minute and 40/10 seconds |

Durable alarms expire tickets and access leases. Loss of authenticated renewal closes the standard client and stops capture. Permission/moderation mutations notify the affected object; monotonic authorization revisions prevent stale issuance/renewal from overriding a newer authorization decision. Pending tickets are invalidated when the revision advances. A ticket is also checked against current authorization when consumed.

The successful REST response for a role/permission/moderation change may include `voiceWarning`. This means the D1 change was saved but immediate signaling notification failed. Show the warning without retrying the already-completed mutation as though it had rolled back. The short lease remains the fallback bound for existing call access.

Rate limits and reservations reduce accidental use; they are not provider billing meters or a guarantee against exhaustion from all clients or other applications. Room signaling has no second provider fallback.

## Optional TURN configuration

Without `TURN_KEY_ID` and `TURN_API_TOKEN`, tickets contain the public Cloudflare STUN configuration. With both encrypted Worker secrets configured, the Worker calls Cloudflare's fixed credential-generation endpoint for one-hour credentials and filters the returned ICE server configuration. The long-term secrets are never sent to the frontend.

If a configured relay cannot issue credentials, the join fails with a clear error. The client does not silently promise connectivity through an unavailable relay. See [VOICE-SETUP.md](VOICE-SETUP.md) for setup, browser support, free allowances, and live verification.
