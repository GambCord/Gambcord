# GambCord v4 API and behavior

The application version is `4.0.0`; HTTP routes retain the `/v1` prefix. This document supersedes the changed behaviors in `API-V2.md` and the historical three-slot voice protocol in `API-V3.md`.

Except for `/health`, preflight, and the two recovery routes, requests require a verified Firebase bearer token. Browser requests must use an allowed origin. Nonempty allowed origin is mandatory for recovery and WebSocket upgrades. The Worker checks current membership, roles, timeouts, block state, and quotas. JSON request bodies are bounded; upload bodies use a separate 1 MiB binary limit.

## Channel kinds and bootstrap

`POST /v1/servers/:serverId/channels` accepts `{name, description?, kind?: "text" | "voice"}`. Omitted kind defaults to text. It requires Manage channels and shares the existing 20-channel-per-server cap. Voice channels have no text timeline, composer, uploads, or reactions. Existing text channels are not converted automatically.

API channel objects use effective kinds `text`, `voice`, `dm`, and `group`. The additive database preserves the original physical `channels.kind` values and adds `channel_extras`; clients should consume the API kind and not query physical storage directly.

`GET /v1/bootstrap` includes `groups` and `blocked` alongside existing servers, channels, DMs, and profile information. Group channels are distinct from one-to-one DMs. Every list is bounded. The API never exposes account email addresses through public profiles.

## Image and GIF upload

| Route | Request | Result |
| --- | --- | --- |
| `POST /v1/channels/:channelId/uploads` | Raw PNG/JPEG/WebP/GIF bytes; matching `Content-Type`; optional URI-encoded `X-File-Name` | `{media, expiresAt}` |
| `GET /v1/uploads/:attachmentId` | Authenticated request | Private raster bytes with fixed image MIME, `no-store`, and `nosniff` |
| `DELETE /v1/uploads/:attachmentId` | Authenticated owner | Deletes an unsent file; a sent file must be removed by deleting/replacing its message |

Upload result:

```json
{
  "media": {
    "kind": "upload",
    "attachmentId": "a-uuid-v4",
    "mime": "image/gif",
    "name": "celebration.gif",
    "size": 12000,
    "width": 320,
    "height": 240
  },
  "expiresAt": 1796083200000
}
```

IDs and timestamps above are illustrative. To send it, use the existing `POST /v1/channels/:channelId/messages` route with a new UUID v4 message `id`, optional caption `body`, and `{kind:"upload", attachmentId}` as `media`. MIME, size, dimensions, and name are taken from stored metadata, not trusted client values. The server binds the file to that owner, channel, and one message.

Pending uploads are owner-only and expire after one hour. A committed file requires access to its undeleted message/conversation. A viewer who blocked the author cannot download it. Access and block state are rechecked after binary retrieval. No Firebase ID token goes into a URL; the browser creates and revokes account-bound blob URLs after authenticated requests.

Limits:

- 1 MiB per stored upload; PNG/JPEG/WebP/GIF only.
- Dimensions at most 8,192 pixels per side and 20 megapixels. Header/dimension validation is not a complete image decoder.
- 64 MiB or 2,000 files app-wide; `UPLOAD_TOTAL_BYTES` may lower the byte cap but cannot raise it above 64 MiB.
- 20 valid upload attempts/account/UTC day and 100/app/UTC day, also subject to API/D1 limits. Attempts that later fail capacity/authorization are not refunded.
- Each new upload reclaims at most 10 expired pending or archived-group files. There is no cron job or unlimited storage promise.

Attachment allocation and message insertion/edit are guarded against concurrent deletion, membership change, and cross-posting. Replacing/deleting an image frees its bytes through database triggers; a failed edit keeps the previous attachment. Repeated accepted message IDs are idempotent. Storage exhaustion returns `507`; changed/missing file assignment returns `409`.

Only images/GIFs use this binary path. Video attachments remain validated HTTPS YouTube, Vimeo, MP4, or WebM links. Legacy image-link records continue to render. Profile and server banner fields continue to use hosted image URLs.

## Friend groups

| Route | Body / action |
| --- | --- |
| `POST /v1/groups` | `{name, friendIds:[uid,...]}`; select 1–9 accepted friends |
| `GET /v1/groups/:id` | Current `{group, members, channel}` |
| `PATCH /v1/groups/:id` | Owner changes `{name}`; 1–48 characters |
| `POST /v1/groups/:id/members` | Owner adds `{userIds:[uid,...]}` from accepted friends |
| `DELETE /v1/groups/:id/members/:uid` | Owner removes another member, or member leaves themselves |

Group objects include `id`, `name`, `ownerId`, `memberCount`, `members`, `createdAt`, and authorization `revision`. There is no separate group-list GET endpoint; bootstrap supplies the current list.

Groups support at most 10 members, 20 joined groups per user, and 5 owned active groups per user. New invitations require accepted friendships with the owner, enabled accounts, available capacity, and no blocked pair among affected participants. These checks occur atomically with writes.

Removing a member revokes read/send/call access. Owner leave transfers ownership to the oldest eligible remaining member with a free ownership slot; the final slot is rechecked inside the same transaction. If every member already owns five groups, return `409 group_owner_limit` without changing ownership/membership. The last departure archives the empty group rather than cascading through all history; archived group images are reclaimed in bounded upload cleanup.

## Block and unfriend

| Route | Action |
| --- | --- |
| `GET /v1/blocks` | `{blocked:[publicProfile,...]}` |
| `POST /v1/blocks` | `{userId}`; block, remove friendship/pending requests, advance privacy revisions, invalidate direct voice |
| `DELETE /v1/blocks/:userId` | Unblock; does not restore friendship |
| `POST /v1/friends/:userId` | Existing `{action:"remove"}` unfriends an accepted relationship |

At most 100 blocked accounts per user; self-blocking is rejected. Either direction of a block denies direct messages, friend requests, and new group invitations. Unfriend alone keeps history and does not forbid further DMs.

Shared servers/groups remain shared. For the blocker, messages by blocked authors have body/media/reactions redacted and image downloads denied. Shared Firestore snapshots remain canonical: personalized redaction is applied on the way out. Reactions to an either-direction blocked author are denied; counts on other visible messages remain anonymous aggregates, avoiding a scan of every reacting identity on each poll.

Conversation polling accepts `knownPrivacyRevision` alongside `knownRevision`, and returns `privacyRevision`. If block state changes, a new page is returned even when the message revision did not. Older clients without the privacy token receive full pages rather than silently preserving a stale blocked view. The UI clears private image caches when privacy changes.

## Account recovery

| Route | Body | Response |
| --- | --- | --- |
| `POST /v1/recovery/password` | `{email}` | Generic `202 {ok,message,retryAfter:60}` |
| `POST /v1/recovery/username` | `{email}` | Same shape; no handle, UID, or account-existence flag |

No Firebase token is required. The exact website Origin must be allowed. Worker variables `FIREBASE_WEB_API_KEY` and `PUBLIC_APP_URL` are required; `PUBLIC_APP_URL` must be an allowed HTTPS website URL with its path, no credentials/query/fragment. Local HTTP is accepted only for localhost/127.0.0.1 development.

The Worker calls Firebase's fixed `accounts:sendOobCode` endpoint. Password flow uses `PASSWORD_RESET`. Username recovery uses `EMAIL_SIGNIN`, `canHandleCodeInApp:true`, and a continuation URL with only `recover=username`. An email address or user-chosen redirect is never copied into that URL. Enable Firebase Email link sign-in for this flow.

Username recovery only attempts delivery for a known enabled user whose normalized email hash was indexed after a verified sign-in. Existing accounts need one verified v4 sign-in to populate that index. The browser completes the Firebase email-link sign-in, verifies the account, and fetches its own handle. Unknown, disabled, provider-error, or exhausted mail-budget cases receive the same generic response. Limits return `429` and `Retry-After`; missing setup returns `503`.

| Gateway limit | Value |
| --- | --- |
| Shared cooldown per email | 60 seconds |
| Per email | 3/hour, 5/day |
| Per source IP | 5/hour, 10/day |
| Total attempts | 200/app/UTC day |
| Provider password-reset attempts | 75/app/UTC day |
| Provider username-link attempts | 4/app/UTC day |

Hash-only identity counters and the verified-email index avoid putting raw email addresses into D1 public profiles. Passwords never pass through the Worker. IP input comes from Cloudflare's trusted connecting-IP header in production. Requests are additionally charged to conservative API/D1 reservations. Provider failures are not refunded; old counters are cleaned in bounded batches.

These limits govern the GambCord gateway. Firebase's public browser API is also directly callable; Firebase's own limits and anti-abuse systems remain authoritative for direct requests. The gateway cannot enforce an account-wide ceiling on all Firebase clients. Spark's documented email-link limit is 5/day, so username recovery is intentionally low-volume. Ordinary email/password sign-in still works without a username. [Firebase Authentication limits](https://firebase.google.com/docs/auth/limits) · [Email-link authentication](https://firebase.google.com/docs/auth/web/email-link-auth)

## Voice protocol 4, camera, and server mute

`POST /v1/channels/:id/voice-ticket` requires `{protocolVersion:4}`. A missing or old version returns `426 voice_upgrade_required` with a reload message. Only dedicated `voice`, `dm`, and `group` channels can call. Server/group rooms support six participants; DMs two. Ticket, renewal, signaling, 55-minute session, and TURN bounds otherwise retain the v3 design.

Authoritative permissions are now:

```json
{"speak":true,"share":true,"camera":true,"serverMuted":false}
```

Microphone requires Send messages and no server mute. Camera/screen video requires Send messages plus Embed media. Screen audio requires both `speak` and `share`. Server mute changes audio permission without revoking camera/screen video or listening. Access and mute revisions are fenced separately: stale tickets cannot cross either change, while a concurrent mute is applied in place during lease renewal. The backend allows at most one fresh authorization retry for that race.

There are exactly four ordered transceiver slots:

| Slot | Media |
| --- | --- |
| 0 | Microphone audio |
| 1 | Screen video |
| 2 | Screen-capture audio |
| 3 | Camera video |

The initial offerer creates them; the initial answerer adopts the native transceivers created by applying that offer. Incoming streams are mapped by slot, not a user-supplied stream name. Subsequent negotiation handles glare and server mute arriving during an offer/answer exchange. SDP send directions are checked at the signaling server, and both sender and receiver enforce current permissions in the standard client.

State messages and peer descriptors add `cameraOn`. The frontend `VoiceSession` exposes `startCamera()`, `stopCamera()`, local/remote camera streams, and `setBlockedUsers(ids)`. Camera capture is gesture-driven, separately cancelable, and cleaned up on leave/logout/access loss.

`POST /v1/servers/:serverId/members/:uid/voice-mute` accepts `{muted:true|false}`. It requires Time out members and the moderation hierarchy. Persistent server mute applies across that server's voice rooms and after rejoining the call; unmute never enables a mic automatically. Changes update current room permissions. Shared-call blocking filters peer discovery and signaling, closes affected standard-client peer connections, and does not eject unrelated members. Group removal/leave revokes access through group revisions and room invalidation.

WebRTC media is peer-to-peer; the signaling service is not a central media filter that controls arbitrary modified clients after they exchange connection information. Permission changes are enforced in the shipped clients and future signaling. Revocation notifications can return `voiceWarning` after a committed mutation if immediate delivery failed; leases provide the fallback bound. Do not retry a successful mutation merely because it included that warning.

## Character limits

Profile handle 3–24; display name 1–40; bio 0–300; new password 8–128; message 0–2,000 with media or 1–2,000 without. Profile fields are checked in both frontend and Worker. Password bounds are applied in the signup UI; configure the matching Firebase password policy to enforce them at the authentication provider as described in `SETUP.md`.
