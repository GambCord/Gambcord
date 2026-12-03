# GambCord

**GambCord v5.3** is a Discord-inspired gaming community app with automatic Tenor GIF search, detailed animated gaming profiles, cropped avatar/banner uploads, a global Minecraft voice-and-text queue, dedicated voice channels, camera and screen sharing, friend groups, compact profile popouts, roles, moderation, and account recovery. Host the static website on GitHub Pages, use Firebase for email accounts, and run the shared backend on Cloudflare Workers, D1, and SQLite Durable Objects.

**New in 5.3:** see voice participants before joining, choose your own username during signup, send GIFs without enlarged black frames or noisy caption strips, restrict app-wide usage to deployment admins, and use a searchable emoji picker with categories and recent choices. Existing v5 users need to update **both the Worker and website**; see [UPDATE-5.3.md](UPDATE-5.3.md). Automatic Tenor search and the profile-picture fix are included.

## Start here

1. Open **[START-HERE.html](START-HERE.html)** for the complete formatted guide, or read **[SETUP.md](SETUP.md)**.
2. Try the local demo: run **START-PREVIEW.bat** on Windows, or `node scripts/preview.mjs`, then visit the printed address and choose **Explore demo**. Demo accounts and conversations are local samples; real calls need deployment.
3. For an existing v1, v2, v3, or v4 installation, use **[UPGRADE.md](UPGRADE.md)**. Keep your existing database, Worker address, Firebase project, secrets, and public configuration.
4. Read **[VOICE-SETUP.md](VOICE-SETUP.md)** for calls, camera/screen capture, server mute, and optional TURN.
5. Read **[QUEUE-SETUP.md](QUEUE-SETUP.md)** for Minecraft matchmaking, its new binding, controls, and limits.

The website needs no frontend build step. Use HTTP/HTTPS; double-clicking `web/index.html` cannot run the JavaScript modules correctly. The separate `START-HERE.html` instructions open directly. The supplied GitHub Actions route is also available for deployment without a local Wrangler installation.

## Features

| Area | Included |
| --- | --- |
| Accounts | Chosen unique usernames, Firebase email/password signup, verification, sign-out, rate-limited password reset and verified username recovery. |
| Communities | Servers, dedicated text and voice channels, invitations, member counts, and server banners. |
| Friends and groups | Friend requests, accept/decline/cancel, unfriend, one-to-one DMs, and groups of up to 10 members selected from accepted friends. Owners can rename groups, add friends, or remove members. |
| Blocking | Block/unblock from profiles and menus; blocked list; prevents direct messages, calls, requests, and group invitations between blocked accounts. Shared-chat messages from people you block are hidden for you. |
| Profiles | Small side popouts, click-off/Escape dismissal, display name, handle, bio, uploaded/cropped avatar and banner, colors, and animated gaming scenes. |
| Roles and moderation | Colored roles, hierarchy, moderators, channel overrides, kick, ban/unban, timeout, server voice mute, and message removal. |
| Messages | Text, emoji, edit/delete, standard emoji reactions, loaded-history search, and paginated history. |
| Uploads | Pick, paste, or drop PNG, JPEG, WebP, or animated GIF files. One attachment per message; optional caption. Private authenticated reads and storage limits. |
| GIF search | Automatically loaded Tenor results, debounced keyword search, categories, draft previews, source attribution, and a GIF upload option. The 12-item starter gallery remains available when live search is unavailable. |
| Video embeds | YouTube, Vimeo, and direct HTTPS MP4/WebM links. Legacy image-link messages still display. |
| Calls | Click a dedicated server voice channel to join; use Call in DMs/groups. Mic mute, deafen, camera, screen share, persistent call dock/stage, and participant controls. |
| Minecraft queue | Join the same deployment’s global queue; randomly pair with a compatible waiting player, talk and text, skip, send a friend request, block, or leave. Java / Bedrock / either preferences. |
| Artwork editor | Upload profile avatars, profile banners, server icons, and server banners; drag, zoom, and crop before saving. |
| Appearance | Cyber Arena interface; seven original animated scenes inspired by Halo, GTA V/VI, Minecraft, cyberpunk, racing, and arcades; reduced motion, theme presets, custom colors, and theme import/export. |
| Reliability | Backend permissions and rate limits, bounded reads, and automatic Firestore-to-D1 message fallback. |

Video/audio calls use small WebRTC mesh rooms: 6 participants in server/group calls and 2 in a DM or Minecraft match. An individual session ends after 55 minutes and can be rejoined. Camera and screen sharing can run together; media is not stored in Firestore or D1. The default uses direct/STUN connections. Some networks require the optional TURN relay described in the voice guide.

Uploaded chat images and profile/server artwork share a bounded D1 store: 64 MiB and 2,000 files across the app. No Firebase Storage or R2 setup is needed. Chat GIFs remain animated. The artwork crop editor accepts still PNG/JPEG/WebP sources up to 20 MiB and exports at most 1 MiB. Profile avatars/server icons export at 512 × 512, profile banners at 1,200 × 400, and server banners at 1,280 × 720. Existing hosted artwork remains visible until changed; new artwork uses file uploads.

The Minecraft queue is global **within your GambCord deployment**. It matches people who are currently waiting on that site, not players on unrelated GambCord installations or inside Minecraft itself. It provides browser voice/text; players exchange their game name and server details, then join Minecraft themselves. Queue text is temporary and is cleared when the match ends.

Bots, recording, a central media server, and full Discord compatibility are outside this release. Chat messages are not end-to-end encrypted. Hosted media can be subject to the source site's embedding restrictions.

Tenor’s public API was discontinued on 30 June 2026. This release reads GIF metadata from Tenor’s public search pages through your existing Worker; it is an unsupported public-page integration, not a revived API. It needs no Tenor key. Tenor can change its page format or restrict this route; the picker then labels and displays the starter gallery. Review [Tenor’s terms](https://tenor.com/legal-terms) before operating this integration. [Official Tenor announcement](https://support.google.com/tenor/answer/10455265?hl=en)

GIF search does not read or write Firestore. It still uses the Worker and bounded D1 rate-limit counters. Search terms go to Tenor through the Worker, without your Firebase token or account ID. GIF images load directly from Tenor’s media host, which receives ordinary browser requests. Selecting a GIF prepares a draft; sending it uses the normal message limits.

## Permissions and privacy

The owner has all permissions. `@everyone` initially allows viewing, sending, reactions, and media. Higher role positions outrank lower ones; role managers cannot grant capabilities they lack or assign equal/higher roles. Moderators cannot target themselves, the owner, or equal/higher-ranked members. The Worker enforces these rules and transaction guards prevent stale authorization from committing writes.

Server voice mute uses the **Time out members** permission and hierarchy. It stops the target's microphone and shared-screen audio in that server, including after rejoining the call. The target remains a listener; camera and screen video follow their media permissions. Unmuting allows the user to enable their mic themselves.

Blocking removes existing friendship and pending requests and prevents further direct contact in either direction. It ends a current Minecraft match and excludes that account from future queue matches. In shared servers or existing groups, each blocker gets a redacted view of the blocked person's messages and no peer audio/video from them in the standard client. Blocking does not remove either account from a shared community. Unfriending does not delete history or prevent DMs; use Block for that.

## Services and fallback

| Service | Purpose |
| --- | --- |
| GitHub Pages | Public HTML, CSS, and browser JavaScript. |
| Firebase Authentication | Email accounts, verification/reset email, and email-link username recovery. |
| Cloudflare Worker | Verified sign-in, permissions, moderation, API, recovery gateway, cached Tenor search, and shared limits. |
| Cloudflare SQLite Durable Objects | Hibernating WebSocket voice signaling and Minecraft matchmaking; one-use tickets, room limits, leases, and bounded counters. |
| Cloudflare D1 | Authoritative messages, image uploads, groups, blocks, profiles, roles, memberships, social state, and quota counters. |
| Cloud Firestore | Bounded, revision-checked snapshots of recent messages. |

Every accepted message is saved to D1 before success. Firestore snapshots use safety reservations of 40,000 reads and 15,000 writes per Pacific day. When that budget is reached or Firestore fails, messages come from D1. This is a message-data fallback; it does not replace Firebase Authentication, D1, the Worker, voice signaling, or exhausted email allowances.

No separate SMTP or email service is needed. On Firebase Spark, the documented email limits include 150 password resets and only **5 email-link sign-ins per day**. GambCord caps its recovery gateway at 75 password-reset attempts and 4 username-link attempts per UTC day. You can always use ordinary email/password sign-in to see your own username. Provider limits and anti-abuse checks still apply. [Firebase Auth limits](https://firebase.google.com/docs/auth/limits)

## Default safeguards

| Safeguard | Default |
| --- | --- |
| Firestore reservations | 40,000 reads / 15,000 writes per Pacific day |
| API budget / D1 reservations | 20,000 accepted requests / 4 million reads / 80,000 writes per UTC day |
| Per-account API rate | 60 requests/minute |
| Tenor search | 8/account/minute, 100/account/UTC day, 2,000/app/UTC day; at most 24 results/request |
| Tenor page fetches | 500/app/UTC day; 15-minute fresh cache and up to 24-hour cached fallback |
| Sends, edits, deletes, reactions | Shared 2-second interval; 10/minute and 150/UTC day |
| Message / recent snapshot | 2,000 characters / 30 messages |
| Username / display name / bio | 3–24 / 1–40 / 0–300 characters |
| New account password | 8–128 characters; configure the matching Firebase password policy |
| Uploaded file | 1 MiB; PNG/JPEG/WebP/GIF only; at most 8,192 pixels per side and 20 megapixels |
| Image storage | 64 MiB or 2,000 files across the app, whichever is reached first |
| Upload attempts | 20/account and 100/app per UTC day |
| Unsent upload lifetime | 1 hour; up to 5 chat files plus 5 unreferenced artwork files reclaimed on each new upload |
| Recovery cooldown | 60 seconds per email, shared between password and username recovery |
| Recovery requests | 5/IP/hour, 10/IP/day; 3/email/hour, 5/email/day; 200 attempts/app/day |
| Recovery provider calls | 75 password-reset and 4 username-link attempts/app/day |
| Server | 100 members, 20 channels of either type, 20 roles including `@everyone` |
| User communities | Own 5 / join 20 servers; 50 one-to-one DMs |
| Groups | 10 members each; own 5 / join 20 groups |
| Friends / blocks | 100 friends / 100 blocked accounts |
| Pending friend requests | 30 outgoing / 50 incoming |
| Reactions | 8 emoji kinds/message; 100,000 records across the app |
| Message storage | 50,000 records, including deleted placeholders |
| Timeouts / bans | Up to 28 days / 100 active bans per server |
| Calls | 6/server or group, 2/DM; 55-minute session |
| Call renewal | Every 45 seconds; expires after at most 90 seconds without renewal |
| Minecraft queue | 64 connected users, 256 distinct participants/day, 500 matches/day |
| Queue search | 5-second interval; 30 searches/user/day; each wait lasts at most 10 minutes |
| Queue text | 500 characters; 2 seconds between sends, 10/minute, 150/user/day, 3,000/app/day |

These application counters are conservative reservations, not provider billing meters. The first reached budget pauses the affected action. Deleted messages retain placeholders; deleting or replacing an uploaded image frees its file storage. The last member leaving a group archives its messages, and later upload requests reclaim that group's files in bounded batches.

The recovery gateway protects requests sent through GambCord. Firebase's web API key is public: a modified client can contact Firebase directly, where Firebase's own quotas and anti-abuse protections apply. Do not promise that an app-side limiter caps all provider usage.

Keep Firebase on Spark and Cloudflare on Workers Free for the free default. Optional TURN has separate usage terms. Conversation refreshes are bounded and pause in hidden tabs; there is no app-wide presence or unread-count service.

## Project files

| Path | Purpose |
| --- | --- |
| `web/` | Publish the complete directory contents, including voice, uploads, effects, crop, and queue modules/styles. |
| `web/config.js` | Public Firebase settings and Worker URL. |
| `backend/` | Worker, additive D1 schema, rules, config, credential helpers. |
| `.github/workflows/` | Optional backend and Pages deployments. |
| `SETUP.md` / `START-HERE.html` | Complete setup and feature guide. |
| `UPDATE-5.3.md` | Current update instructions, five issue fixes, and deployment-admin UID configuration. |
| `UPDATE-5.2.md` | Earlier automatic Tenor search update and provider integration details. |
| `UPDATE-5.1.md` | Historical v5.1 notes: profile-picture fix and the original starter gallery. |
| `UPGRADE.md` | Preserve an older deployment while updating to v5.3. |
| `VOICE-SETUP.md` | Voice, camera, screen sharing, server mute, relay, and live checks. |
| `QUEUE-SETUP.md` | Minecraft queue deployment, usage, limits, and two-account checks. |
| `API-V5.md` | Artwork upload/commit protocol, gaming effects, and Minecraft queue API. |
| `API-V4.md` | Chat uploads, groups, privacy, recovery, and voice protocol 4, retained in v5. |
| `API-V2.md` / `API-V3.md` | Historical API details; v4/v5 supersede changed behaviors. |
| `TEST-REPORT.md` | Verification and repeatable checks. |

Never publish service-account private keys, Cloudflare tokens, local secret files, or private database exports. Firebase web config is public; its service-account credential belongs only in the Worker secret.

GambCord is independent and is not affiliated with Discord, GitHub, Google, Cloudflare, or the games referenced by its original theme artwork.
