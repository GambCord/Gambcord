# GambCord v5 API additions

Version `5.3.0` keeps the `/v1` HTTP prefix and **voice protocol 4**. This document covers explicit username registration, administrator-only usage details, server voice rosters, the shared emoji catalog, automatic Tenor search, uploaded profile/server artwork, the expanded effect catalog, and the Minecraft matching queue. [API-V4.md](API-V4.md) remains the reference for ordinary channels, chat attachments, friend groups, blocking, recovery, moderation, and the four-slot camera/screen-sharing protocol. Its statements about automatic profile creation and hosted image URLs are superseded here. Older voice protocol 3 clients must still upgrade.

Except for the existing public/recovery routes and ticket-authenticated WebSocket upgrades, API calls require a verified Firebase ID token in `Authorization: Bearer …`. Browser requests must use an allowed website origin. WebSocket upgrades require a nonempty, exactly allowed `Origin`; their short-lived tickets replace a bearer header. Never place a Firebase ID token in a URL. Ordinary errors retain `{error:{code,message,retryAfter?}}`, with `Retry-After` on applicable HTTP failures. Timestamps are epoch milliseconds; retry delays are seconds.

Implementation references: [index.js](backend/src/index.js), [admin.js](backend/src/admin.js), [artwork.js](backend/src/artwork.js), [social.js](backend/src/social.js), [community.js](backend/src/community.js), [queue.js](backend/src/queue.js), [voice.js](backend/src/voice.js), and [uploads.js](backend/src/uploads.js).

## Explicit username registration — v5.3

Creating a Firebase email/password account and creating its GambCord profile are separate steps. The client collects a required username during signup, saves that intent while email verification is pending, and completes registration with a refreshed, verified Firebase ID token. The backend never derives a username from an email address or generates a substitute username.

```http
POST /v1/register
Authorization: Bearer <verified Firebase ID token>
Content-Type: application/json

{"handle":"your_username","displayName":"Your display name"}
```

`handle` is trimmed and lowercased, then must contain 3–24 ASCII letters, digits, or underscores (`[a-z0-9_]`). It must be unique across this deployment. `displayName` is optional, defaults to the normalized handle, and must contain 1–40 characters. Client-supplied account IDs are ignored; the verified Firebase token identifies the account. A successful response is `{user:<ordinary enriched profile>}` with HTTP 200.

The database's unique constraint decides concurrent username claims. A taken handle returns `409 handle_taken`; the account remains unregistered and may retry with another chosen name. Registration for an existing Firebase UID returns its existing profile unchanged, even if a different valid handle was submitted. It cannot rename an existing profile. Existing accounts keep their usernames, including older generated `gamb_…` handles; use the existing `POST /v1/profile` route to change them.

An authenticated account without a GambCord profile receives `409 profile_required` from `GET /v1/bootstrap` and ordinary account routes. Clients must show a finish-registration form for that same Firebase account, including after a reload where signup intent is missing. Do not create a second Firebase account, retry bootstrap in a loop, or silently choose a random handle. Email verification is still required for `/v1/register`; unverified accounts receive the existing `403 email_not_verified`. The existing origin, API rate, and daily D1/application limits apply before registration writes. A registration call reserves 100 D1 reads and 24 writes as conservative application counters.

## Deployment-administrator capability and usage details — v5.3

Configure `APP_ADMIN_UIDS` in the Worker environment as a comma-separated list of exact Firebase Authentication UIDs. Whitespace around entries is ignored. An absent/empty value grants this capability to nobody. Server ownership, community roles, display names, profile fields, and being the first user never grant app administration.

`GET /v1/bootstrap` includes:

```json
{"capabilities":{"appAdmin":false}}
```

The existing `GET /v1/status` route now requires that deployment capability and otherwise returns `403 app_admin_required`. Configured administrators still receive detailed usage/reservation counts, limits, reset time, and provider status reasons. Disabled or unverified accounts remain unable to access authenticated routes, even if their UID is configured.

For ordinary users, every route that returns a top-level `status` object—including bootstrap, message pages, sends, edits, deletions, and reactions—returns only this shape:

```json
{"status":{"mode":"backup","reason":"Chat is connected."}}
```

`mode` is `firestore` or `backup`. Normal responses omit read/write reservations, request counts, limits, reset times, and detailed provider failure reasons. Filtering happens on the backend, so hiding an interface element is not the authorization boundary. Upload/artwork responses do not expose app-wide status counters. Ordinary validation/rate-limit errors retain their existing error codes, user-action explanations, and retry delays.

## Server voice presence before joining — v5.3

`GET /v1/servers/:serverId/voice-presence` reads the live roster for the selected server. It requires an enabled, registered, verified account with current server membership. It does not request a join ticket, access microphone/camera, connect a voice session, or use Firestore.

```json
{
  "serverId":"server-id",
  "updatedAt":1796083200000,
  "pollAfterMs":30000,
  "channels":[{
    "channelId":"voice-channel-id",
    "participants":[{
      "id":"firebase-user-id",
      "profile":{
        "id":"firebase-user-id","uid":"firebase-user-id",
        "displayName":"Player","handle":"player","color":"#a79aff",
        "avatarUrl":"","avatarAssetId":null,"effect":"none"
      },
      "permissions":{"speak":true,"share":true,"camera":true,"serverMuted":false},
      "muted":false,"deafened":false,"sharing":false,"cameraOn":false
    }]
  }]
}
```

IDs, timestamps, and profile values above are illustrative. The shape reuses the existing voice `publicPeer` representation; profiles are snapshots from the active voice session. Empty, visible voice channels are included. Hidden channels are omitted entirely. Responses contain at most 20 channels and six participants per channel. DM, group, and Minecraft queue calls are not exposed through this server endpoint.

The backend reads the existing server Durable Object once and filters its sockets through current membership, bans, timeouts, account state, and either-direction blocks. Expired voice leases/sessions are removed. Membership/block filtering and the final authorization revision check share a D1 transaction. A concurrent server permission change returns `409 permissions_changed` with no roster; discard any cached result and refresh the server. Missing or disabled voice configuration returns `503 voice_not_configured`.

Clients should request only the selected server while the tab is visible and online, and skip polling if it has no visible voice channels. Respect the returned `pollAfterMs` between normal refreshes (currently 30 seconds); slower idle refreshes are encouraged. Cancel old requests and clear cached presence on logout, server changes, and authorization failure. Initial selection and known join/leave events may trigger an immediate refresh. This endpoint is a polling snapshot; it is not an instant push notification for every member change.

All existing API/daily safety limits remain active. Each presence call conservatively reserves 1,800 D1 reads and 16 writes, covering bounded membership/role/permission reads rather than one request per voice channel. These are application reservations, not provider billing measurements. Voice media remains peer-to-peer.

## Shared emoji catalog and reactions — v5.3

The composer/reaction picker and backend share the data-only [emoji-data.js](web/emoji-data.js) catalog. It exports `EMOJI_CATALOG` (entries containing `emoji`, `name`, `category`, `keywords`, and `aliases`), `EMOJI_VALUES`, `EMOJI_CATEGORIES`, and `POPULAR_EMOJIS`. The shipped catalog contains 218 Unicode emoji values and retains all previously supported reaction values. No emoji service/API key is required.

The existing reaction endpoint and payload remain unchanged:

```text
POST /v1/channels/:channelId/messages/:messageId/reactions
{"emoji":"🎮","active":true}
```

Only catalog emoji are accepted for reactions; arbitrary strings and concatenated sequences return `400 invalid_reaction`. The legacy plain heart `❤` is normalized to `❤️`. One message still supports at most eight distinct reaction types, with idempotent add/remove operations, viewer-specific `me` flags, and the existing shared content-action rate and storage limits. Emoji inserted into message text remain ordinary text, subject to existing message validation and limits.

## Automatic Tenor search — v5.2

`GET /v1/gifs/tenor?q=gaming` requires the ordinary verified account and allowed-origin checks. The optional `q` parameter is normalized, limited to 80 characters, and defaults to `gaming` when blank. Duplicate `q` parameters and invalid text return HTTP 400. The browser waits 550 milliseconds after typing, requires at least two characters for a typed search, and cancels outdated results.

The response contains `{provider:'tenor',source:'public-page',query,results,cached,stale}`. Each of the at most 24 `results` has a string `id`, plain-text `title`, direct HTTPS `media.tenor.com` GIF `url`, matching HTTPS `tenor.com/view/…` `pageUrl`, and numeric `width` and `height`. IDs remain strings because they may exceed JavaScript's safe-integer range. A recognized empty gallery produces `results:[]`; an unrecognized or denied upstream response is an error.

Select a result by sending the existing message attachment shape `{kind:'gif',url}` through the ordinary message endpoint. Search does not send a message or bypass media permissions. Source metadata is not trusted as part of message storage; messages from verified Tenor media URLs still receive a safe link to their GIF source.

Search requests have fixed limits of 8/account/minute and 100/account/UTC day. The app permits at most 2,000 search calls and 500 actual Tenor page requests per UTC day. `TENOR_SEARCHES_PER_DAY` and `TENOR_FETCHES_PER_DAY` can lower the two app-wide ceilings. `TENOR_SEARCH_ENABLED="false"` disables live discovery. These are additional guards within the existing API and D1 budgets; each accepted endpoint call conservatively reserves 100 D1 reads and 32 D1 writes. Search makes no Firestore database requests.

Results are fresh for 15 minutes. Public metadata may be reused for up to 24 hours if an upstream failure or fetch budget prevents refreshing; those responses set `stale:true`. The Worker has a bounded in-memory cache, same-query request coalescing, and an optional Cloudflare cache local to each data center. Shared D1 counters enforce totals across instances. Limits still apply to backend cache hits; the browser's bounded session cache avoids those calls entirely when possible.

An actual page request is limited to 512 KiB and six seconds, including the response body. Redirects, denials, invalid formats, and failures stop the request and activate a shared cooldown of at least 60 seconds; longer upstream `Retry-After` values are honored up to 24 hours. Failed requests consume their reserved fetch allowance. HTTP 429 covers account/app search limits, and HTTP 503 covers disabled, unavailable, busy, or exhausted upstream discovery. Applicable errors include `retryAfter`; clients must not automatically retry or poll.

This is an unsupported public-page integration, not the retired Tenor API. The Worker requests public search HTML without forwarding user tokens, cookies, or account IDs, parses visible GIF markup without executing scripts, and sends only validated metadata to the client. GIF files load directly from Tenor. Provider availability, terms, and upgrade instructions are explained in [UPDATE-5.2.md](UPDATE-5.2.md). No schema or Durable Object migration is added in v5.2. Implementation: [tenor.js](backend/src/tenor.js).

## Uploaded profile and server artwork

Artwork uses a two-step operation: upload the cropped bytes, then save the returned asset ID in profile or server settings. An upload alone does not change a profile or server.

| Route | Request | Result / access |
| --- | --- | --- |
| `POST /v1/profile/artwork/avatar` | Raw PNG, JPEG, or WebP bytes | Pending avatar owned by the authenticated account |
| `POST /v1/profile/artwork/banner` | Same | Pending profile banner owned by the authenticated account |
| `POST /v1/servers/:serverId/artwork/icon` | Same | Pending icon; current server membership, Manage server permission, and no active server timeout required |
| `POST /v1/servers/:serverId/artwork/banner` | Same | Pending server banner; same authorization |
| `GET /v1/artwork/:assetId` | Authenticated request | Authorized image bytes |
| `DELETE /v1/artwork/:assetId` | Authenticated uploader | Discard an uncommitted image; `{ok:true}` |

Use the image's matching `Content-Type`, with optional URI-encoded `X-File-Name`. These are raw binary requests, not multipart forms or JSON/base64. The backend checks the raster header, dimensions, and content type. It does not accept SVG, HTML, or GIF artwork. Animated GIFs remain supported by the v4 **chat** upload routes.

Successful creation returns this shape:

```json
{
  "artwork": {
    "id": "dd18ba54-78c2-4b40-a56b-cb550021db56",
    "mime": "image/webp",
    "name": "avatar-cropped.webp",
    "size": 41200,
    "width": 512,
    "height": 512
  },
  "expiresAt": 1796086800000
}
```

Values are illustrative. An uncommitted asset expires one hour after upload. Commit it with one of the existing settings routes:

| Settings route | New request fields | Response |
| --- | --- | --- |
| `POST /v1/profile` | `avatarAssetId`, `bannerAssetId`, plus the existing profile fields | `{user:profile}` |
| `PATCH /v1/servers/:serverId` | `iconAssetId`, `bannerAssetId`, plus existing `name`, `icon`, `color`, and legacy `bannerUrl` | `{server}` |

Example profile save:

```json
{
  "avatarAssetId": "dd18ba54-78c2-4b40-a56b-cb550021db56",
  "effect": "ringworld"
}
```

The authenticated account selects which profile is edited; a supplied `uid` or `id` cannot target another account. Profile responses now include `avatarAssetId` and `bannerAssetId`, each a UUID or `null`. Server responses include `iconAssetId` and `bannerAssetId`. Existing `avatarUrl`, `bannerUrl`, and the server's short text/emoji `icon` remain for compatibility and fallback rendering.

### Preserve, remove, and replace semantics

| Request choice | Result |
| --- | --- |
| Omit an asset field and its corresponding legacy URL field | Preserve that image selection |
| Supply a valid asset UUID | Select and commit that image; clear the corresponding legacy URL |
| Supply `null` for an asset field | Remove that uploaded image; for avatars/banners, also clear the corresponding legacy URL |
| Supply `avatarUrl` or `bannerUrl` while omitting the corresponding asset field | Clear that uploaded selection and apply the validated legacy URL |
| Supply both an asset field and a corresponding legacy URL | The explicit asset choice takes precedence, including `null` |
| Change a server's text/emoji `icon` without `iconAssetId` | Preserve its uploaded icon; use `iconAssetId:null` to show the text/emoji fallback |

Use `null`, not an empty string, to clear an asset. Omitted customization fields are preserved; the settings route does not require resending every field.

Each asset is bound to its kind and scope. A profile avatar cannot become a banner; one profile cannot claim another profile's image; an asset from one server cannot be attached to another server. A pending server asset can be committed only by its uploader with current server-management permission. Once committed, current authorized managers can preserve/reuse that server's artwork regardless of which manager uploaded it.

Asset availability and authorization are rechecked inside the save transaction. Expired/missing/mismatched artwork returns `409 artwork_unavailable`; a concurrent profile/settings change can return `409 profile_changed` or `409 artwork_changed`. Invalid asset IDs return `400 invalid_artwork`. A failed save keeps the previous referenced artwork. Successful saves perform bounded cleanup of superseded, unreferenced assets.

### Visibility and storage limits

Pending profile artwork is visible only to its uploader before expiry. Pending server artwork additionally requires current membership in that server. Referenced, committed profile artwork follows the application's public-profile visibility: any authenticated enabled account can fetch it, including without a shared server or friendship. A block does not make public profile artwork private. Referenced server artwork requires current server membership; membership is rechecked after retrieving the bytes. Reads also recheck that the uploader is enabled and that the asset is still current or still belongs to the pending uploader.

Binary responses use the stored raster MIME, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and an inline fixed-extension filename. Fetch them with authorization and create a local object URL for display; the asset path is not an anonymous image-hosting URL. The supplied frontend revokes account-bound image URLs when their cache is cleared.

Only an uploader can discard their pending image directly. An absent image returns `{ok:true}` on delete; another uploader's image returns `403 artwork_owner_required`; committed artwork returns `409 artwork_already_saved` and must be removed through settings.

Artwork shares these limits with chat image/GIF attachments:

| Limit | Value |
| --- | --- |
| Stored/uploaded bytes per file | 1 MiB |
| Server-accepted dimensions | At most 8,192 pixels per side and 20 megapixels |
| Combined chat attachment + artwork storage | 64 MiB and 2,000 files across the deployment |
| Valid upload attempts per account | 20 per UTC day |
| Valid upload attempts across the app | 100 per UTC day |
| Pending lifetime | One hour |

`UPLOAD_TOTAL_BYTES` can lower the storage byte cap, with a 1 MiB minimum; it cannot raise the 64 MiB maximum. Attempts that later fail capacity or a concurrent authorization check are not refunded. New uploads reclaim at most five expired/archived chat attachments and five old unreferenced artwork files. Profile/server saves reclaim at most four superseded committed artwork files in the relevant scope. Storage exhaustion returns `507 upload_storage_limit`; upload quotas return `429`. API/D1 reservations also apply. There is no unlimited-storage or continuous-cleanup guarantee.

### Browser crop contract

[crop.js](web/crop.js) accepts a local PNG/JPEG/WebP source up to **20 MiB and 60 megapixels**, then generates a smaller still image before upload. Those larger limits describe local input only; they do not increase the server's limits above. The browser outputs WebP where supported, with JPEG/PNG fallback, and rejects output larger than 1 MiB.

| Crop kind | Output | Aspect ratio |
| --- | --- | --- |
| `avatar` — profile avatar or server icon | 512 × 512 | 1:1 |
| `profileBanner` | 1,200 × 400 | 3:1 |
| `serverBanner` | 1,280 × 720 | 16:9 |

`cropImage(file,{kind,document,signal})` returns a `File`, or `null` after cancellation. `cancelActiveCrop()` also cancels pending decoding, for logout or dialog teardown. The cropper supports drag/touch positioning, zoom, keyboard controls, and reset. GIFs receive an explicit still-image-only explanation; they are not silently converted by the artwork picker. The HTTP API validates raster bounds but does not require these exact frontend crop dimensions.

## Profile effect catalog

`POST /v1/profile` accepts these `effect` values. Omission preserves the existing effect; use `"none"` to remove it. Unknown values return `400 invalid_effect`.

| Stored ID | Picker label | Original scene inspiration |
| --- | --- | --- |
| `none` | Clean | Existing avatar and banner |
| `ringworld` | Ringworld | Halo-style orbital ring, mountains, visor HUD |
| `los_santos` | Los Santos | GTA V-style city, palms, helicopter, searchlight |
| `vice_city` | Vice Nights | GTA VI-style coastal sunset, neon road, palms |
| `overworld` | Overworld | Minecraft-style floating blocks, tree, portal |
| `night_city` | Neon District | Cyberpunk city, rain, signage, drone |
| `midnight_run` | Midnight Run | Night racing highway, car, light trails |
| `arcade` | High Score | Arcade cabinet, pixel ship, colored blocks |

Legacy stored IDs remain accepted: the v5 renderer maps `glow` to `night_city`, `sparkle` to `arcade`, and `orbit` to `ringworld`. The API may return the stored legacy ID rather than a canonical replacement. The richer values use additive profile metadata, preserving the old database table's legacy constraint.

The scenes are original code-native SVG/CSS artwork, with no downloaded game logos or required asset service. They decorate compact banners and picker previews; small chat avatars use static frames. Reduced-motion settings disable animation. Renderer exports and the catalog are in [effects.js](web/effects.js), with presentation in [effects.css](web/effects.css).

## Minecraft global queue

“Global” means all eligible users of **this GambCord deployment**, coordinated by one `GambCordMinecraftQueue` Durable Object. It does not combine unrelated GambCord installations, connect to a Minecraft server, create a game world, or bridge Java and Bedrock editions. Players arrange the game themselves after matching.

The `MINECRAFT_QUEUE` binding must exist and `MINECRAFT_QUEUE_ENABLED` must not equal `"false"`; otherwise requests return `503 queue_not_configured`. Queue text needs that binding and D1. Joining voice additionally needs `VOICE_ROOMS` and the existing voice configuration.

### Ticket, connection, and lease

| Route | Request | Result |
| --- | --- | --- |
| `POST /v1/minecraft/queue-ticket` | `{edition:"java"|"bedrock"|"either"}`; omitted edition defaults to `either` | `{ticket,expiresAt,wsUrl,renewAfterMs,limits}` |
| `GET /v1/minecraft/queue?ticket=…` | WebSocket upgrade, exact allowed Origin | Single queue WebSocket |
| `POST /v1/minecraft/queue-lease` | `{connectionId}` | Current queue state and renewed expiry |
| `POST /v1/minecraft/queue-leave` | `{connectionId}` | Disconnect this account's queue session; `{ok:true}` even if already absent |

Append the single-use ticket to the returned `wsUrl`; do not construct a Durable Object address. Tickets last 30 seconds and are consumed before account/capacity acceptance. A failed or expired upgrade requires another ticket. Each account may have one live queue connection across tabs. A new ticket replaces that account's previous unused ticket.

After upgrade, `queue-welcome` includes `connectionId`, `expiresAt`, `sessionEndsAt`, `state`, `edition`, `waitingSince`, `match`, a compact `profile`, and `limits`. Initial state is `idle`. Renew using the authenticated lease endpoint after the returned `renewAfterMs` — currently 45 seconds. Queue access leases last at most 90 seconds; the connection ends after 55 minutes even with renewals. WebSocket `ping` is not an authenticated lease renewal.

A state or lease response has this general shape:

```json
{
  "connectionId": "6d9207a3-4dbc-4100-b52f-a8f5954e5137",
  "expiresAt": 1796083290000,
  "sessionEndsAt": 1796086500000,
  "state": "matched",
  "edition": "either",
  "waitingSince": null,
  "match": {
    "matchId": "2e9074c0-510b-4aa0-af25-4ef34017a615",
    "channelId": "queue_2e9074c0-510b-4aa0-af25-4ef34017a615",
    "peer": {"id":"peer-account-id","displayName":"Player","handle":"player"},
    "edition": "java",
    "createdAt": 1796083200000
  }
}
```

Values and the abbreviated profile are illustrative. Queue profiles contain `id`, `uid`, `displayName`, `handle`, `color`, `effect`, `avatarUrl`, `avatarAssetId`, and `bannerAssetId`. Legacy avatar URLs longer than 384 characters are omitted from this compact snapshot. Queue packets never expose email addresses or Firebase tokens. They contain a ticket-time profile snapshot, not a live profile subscription.

### Client WebSocket messages

Send JSON text packets:

| Type | Additional fields | Behavior |
| --- | --- | --- |
| `find` | None | Enter the waiting pool; repeated find while waiting/matched returns the current state |
| `skip` | `matchId` | End this match and attempt a new search for the sender |
| `leave` | Optional `matchId` | End a matching current pair or cancel waiting, while keeping the connection idle |
| `text` | `matchId`, UUID v4 `id`, `body` | Send 1–500 characters to the active pair |
| `ping` | None | Receive `pong`; does not extend the lease |

A supplied stale `matchId` cannot skip a newer pair. A stale skip receives `queue-state`; stale text receives `409`-equivalent WebSocket error `queue_match_changed`. Supplying the active match ID on leave protects against accidentally ending a newer match; leaving without a match ID targets the current state.

The matcher selects randomly among currently waiting compatible accounts. `either` is compatible with either specific edition; when both choose `either`, the match edition remains `either`. Either-direction blocks and disabled accounts exclude a pair. Each connection remembers its last three partners and avoids them during that connection; this is not a permanent rematch ban. There is no scheduled polling scan or simulated partner: eligible players must actually be waiting. An unsuccessful search expires after ten minutes.

### Server WebSocket events

| Type | Fields / meaning |
| --- | --- |
| `queue-welcome` | Queue state, own compact profile, and limits; sent after upgrade |
| `queue-waiting` | `waitingSince`, `waitingCount`; waiting count is a snapshot across the deployment's editions |
| `queue-matched` | `matchId`, `channelId`, compact `peer`, selected `edition`, `createdAt` |
| `queue-state` | Full current state, such as after a stale skip |
| `queue-message` | `matchId`, `message:{id,body,author,createdAt}`; echoed to sender and delivered to partner |
| `queue-message-ack` | `matchId`, `id`; recognizes a recent duplicate without resending text |
| `queue-ended` | `matchId`, `reason`, `canFind:true`; both participants leave that match |
| `queue-idle` | Optional `reason`, including `search-expired` or `request-failed` |
| `pong` | Response to ping |
| `error` | `code`, `message`, optional `retryAfter`; this is a flat WebSocket object, unlike the HTTP error wrapper |

End reasons include `skipped`, `peer-left`, `blocked`, and `expired`; disconnects caused by invalid packets or packet rates can also end a match. The partner of a skipping/departing user stays idle and chooses when to search again. The skipper's new search is still subject to rate/quota checks: the old match can end even when the next search is refused. `canFind:true` does not bypass those limits. Clients must stop match voice and clear temporary chat when a match ends or the queue disconnects.

### Temporary text and friendships

Queue text is sent only to the active pair. It is not stored as chat history in D1 or Firestore and has no history, upload, embed, edit, delete, or reaction endpoint. The shipped client retains only the last 40 messages in memory and clears them when the match changes or ends. The backend retains the last eight sent message IDs per participant/current match for bounded duplicate suppression; this is not durable replay or an exactly-once delivery promise. Generate a new UUID v4 for each new message.

To retain contact after a match, use the existing authenticated friend route: `POST /v1/friends` with `{userId:peer.id}` or `{handle:peer.handle}`. This creates a normal pending request; the other player must accept. `POST /v1/blocks` with `{userId:peer.id}` saves the ordinary block and also ends a current matching queue pair. Existing friend/block caps and authorization remain in force.

### Queue limits

These are application safety ceilings, also subject to the existing API/D1 reservations and provider availability:

| Limit | Value |
| --- | --- |
| Concurrent queue connections | 64 across idle, waiting, and matched states |
| Pending tickets | 32 |
| Daily tracked accounts | 256 per UTC day |
| Queue ticket attempts | 3-second account cooldown; 30/account/UTC day |
| Find attempts | 5-second account cooldown; 30/account/UTC day |
| Successful matches | 500/deployment/UTC day |
| Text | 1–500 characters; 2 seconds between sends |
| Text rate | 10/account/minute, 150/account/UTC day, 3,000/deployment/UTC day |
| WebSocket packets | 4,096 UTF-8 bytes; 60/connection/minute and 20/connection/10 seconds |
| Waiting search / connection lifetime | 10 minutes / 55 minutes |
| Access lease / suggested renewal | 90 seconds / 45 seconds |

Minute and ten-second counters use fixed time buckets. Oversized/non-text packets and packet-rate violations disconnect with code `4008`; lease/session expiry uses `4000`. Finding and sending text reserve conservative app API/D1 capacity before their database authorization work; ordinary authenticated ticket/lease/leave requests also pass through the gateway limits. Daily account counters survive reconnecting within the same UTC day. No queue text is mirrored to Firestore, and the queue has no separate matching-service fallback when its Durable Object or D1 budget is unavailable.

### Virtual voice rooms

Each active match exposes an ephemeral `channelId` of the form `queue_<match UUID>`. It is not a persisted server/DM/group channel and does not support the regular message/upload routes or appear in bootstrap's channel list.

Use the existing voice routes:

```text
POST /v1/channels/queue_<match UUID>/voice-ticket
{"protocolVersion":4}

POST /v1/channels/queue_<match UUID>/voice-lease
{"connectionId":"<voice connection UUID>","protocolVersion":4}
```

The queue connection ID and voice connection ID are separate. Keep renewing both active services. The voice ticket response retains the v4 shape: `ticket`, `expiresAt`, `protocolVersion`, opaque `wsUrl`, `iceServers`, `relayAvailable`, `permissions`, `maxPeers`, and `renewAfterMs`. Match rooms support exactly two peers, with `{speak:true,share:true,camera:true,serverMuted:false}` while authorization remains valid. The four ordered media slots remain microphone, screen video, screen audio, and camera. A match does not grant access to anyone outside that pair.

Current pair membership, account state, and blocks are checked during voice ticket issuance, ticket consumption, and authenticated renewal. Skip, leave, expiry, and block revoke the match's voice authorization and invalidate pending voice tickets. The shipped client stops capture/connections immediately on match loss. If immediate backend voice invalidation fails, an `error` event with `queue_voice_delay`, or a committed block response with `queueWarning`, reports a fallback delay of up to 90 seconds. A saved block remains saved; do not retry the mutation as if it rolled back. Ended virtual-room application storage is cleaned after outstanding ticket/revocation fences expire.

Voice remains WebRTC peer-to-peer with the existing optional TURN relay. Media does not pass through D1 or Firestore. The signaling service cannot centrally filter media already exchanged between arbitrary modified clients; the standard client and future signaling enforce the documented lifecycle and permissions. The existing v4 microphone/camera consent flow and TURN/network limitations still apply.

## Website 5.1 compatibility

Website v5.1 uses the same v5.0 backend and schema. Tenor gallery selections use the existing `{ "kind": "gif", "url": "https://media.tenor.com/…/name.gif" }` message-media contract. Source labels are derived from the included catalog; arbitrary client attribution fields are not trusted. No GIF search endpoint or Tenor API credential is introduced. Avatar fields remain `avatarAssetId`/`avatarUrl`; the updated UI calls this the profile picture. See [UPDATE-5.1.md](UPDATE-5.1.md).
