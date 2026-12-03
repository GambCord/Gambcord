# GambCord 5.3.0 — validation report

Prepared **3 December 2026**.

## Current release results

**403 automated tests pass, with no failures or skips.** The current frontend was also exercised in a real Chrome browser through the managed local preview. The production Worker bundles successfully and starts in native local workerd. These are development checks; no production account or website was deployed.

| Current suite | Passed |
| --- | ---: |
| Root backend/security, SQL integration, client transport, crop, GIF, and emoji tests | 304 |
| Main frontend DOM workflows, including the five requested fixes | 88 |
| Emoji picker and GIF presentation DOM tests | 6 |
| Browser-focus event sequencing regressions | 5 |
| **Total** | **403** |

Run from the project root with Node.js 24 or newer:

```sh
npm test
npm run check
```

Run the frontend tests separately:

```sh
cd qa
npm install
npm test
```

The root suite runs actual Worker routes and SQL using Node's SQLite adapter. Firebase tokens have test-generated signatures; Google discovery, email, Firestore, and provider responses use controlled fixtures. No live verification emails are sent by the tests. The frontend suite runs the actual app and picker modules in jsdom with explicit voice, upload, auth, and network adapters.

## Five issue fixes covered

### Voice rosters before joining

Backend tests exercise the server-wide presence endpoint and actual authorization queries: members can see permitted voice channels without requesting a join ticket, while hidden channels, blocked peers, removed/banned users, disabled accounts, timeouts, expired sessions, and membership/privacy races are filtered or denied. Results are bounded by the existing server/channel and six-peer limits. The endpoint does not call Firestore.

Frontend tests confirm participant names and counts appear in the channel list and voice page before a VoiceSession is created. One request covers the current server; repeated rendering does not bypass its 30-second minimum. Tests cover hidden-page cancellation, server navigation, sign-out, late responses, filtering blocked/duplicate/unknown peers, and clearing stale data with Retry-After backoff.

### Chosen usernames

Registration tests cover verified-email requirements, validation and case normalization, unique-name conflicts and concurrent claims, idempotent retries, and disabled users. Bootstrap no longer creates a generated handle. Existing accounts are preserved.

Frontend tests enter a username through the real signup controls, preserve it by Firebase UID through the verification step, and verify the exact registration payload. They cover taken names, retrying with the same signed-in account, missing-profile completion, different-account isolation, optional browser storage, and absence of email/password in the saved username draft.

### Private usage information

Tests verify exact Firebase UID matching against APP_ADMIN_UIDS. Community ownership, moderator roles, usernames, and client-supplied fields cannot grant deployment administration. Ordinary users are denied /v1/status and receive only the allowlisted connection state from other responses; counters, limits, reset times, and detailed provider reasons are removed.

Frontend tests check hidden quota controls for ordinary accounts, explicit admin visibility, sanitizing cached status, closing an open dashboard on capability revocation, and removing stale controls after a backend admin denial.

### GIF presentation

Existing upload, media URL validation, opt-in video, Tenor search, provider caching, and stale-picker tests still pass. Updated assertions require image/GIF messages to omit the large caption strip while retaining accessible source actions. GIF picker tests check intrinsic image dimensions, hidden title overlays, attribution in the footer, and usable error states.

Real-browser inspection verified a portrait GIF whose source was 141 × 200 pixels rendered as a 141 × 200 image in a matching 141 × 200 transparent container, with no caption strip. The picker grid was measured after loading mixed-aspect GIFs: the next row began 10 pixels below the previous row, with no overlap. Natural row sizing was corrected after this check exposed shrinking grid tracks.

### Rich emoji picker

The shared catalog contains 218 unique supported emojis in eight categories. Tests cover catalog/backend compatibility, search names and aliases, gaming terms, bounded recent choices, account isolation, unavailable storage, safe selection, keyboard navigation, Escape, stale disposal, composer caret replacement, message length limits, reactions, and the existing eight-reaction-type ceiling.

The real browser exposed two gaps beyond the original DOM tests: an obsolete absolute-position rule collapsed the new popover, and an intermediate blur could close it before a mouse/touch selection. Both were fixed. Five dedicated event-sequence regressions model pointer press, blur to body, a microtask checkpoint, and the later focus/click. Browser retesting confirmed insertion and reaction selection through actual mouse clicks. The popup and gaming category were visually inspected within the desktop viewport.

## Native runtime and packaging

Wrangler **4.168.0** bundled the direct production Worker, including web/emoji-data.js: **268.50 KiB / 65.49 KiB gzip**. The shared data file must remain available at that relative path when deploying the backend.

The native local workerd health check returned HTTP 200:

```json
{"ok":true,"app":"GambCord","version":"5.3.0"}
```

The local runtime was stopped after the check. Version 5.3 needs no new database schema or Durable Object migration for an existing v5 installation, and the voice wire protocol remains version 4. Older native queue, upload and WebRTC evidence is retained below as historical evidence, not a claim that those live media scenarios were rerun for this update.

The configuration checker passes its credential-safety check and reports the intentionally blank project settings in the full template. The update archive excludes web/config.js and backend/wrangler.toml so copying it over an existing project preserves those settings. The guide explains adding APP_ADMIN_UIDS manually and deploying both the Worker and frontend.

## Remaining checks on your deployment

Actual Firebase account/email delivery and cross-account voice visibility still require the configured production backend. After updating both parts, follow UPDATE-5.3.md with two accounts: join voice in one and view the roster in the other, verify a chosen username, confirm ordinary/admin usage access, and send a portrait GIF and a reaction.

No live microphone, camera, screen capture, peer-to-peer audio/video delivery, TURN relay, mobile-browser layout, or production quota exhaustion was tested in this update. The rate limiter and fallback retain their prior coverage and finite provider limits. A voice roster is a bounded snapshot; remote joins/leaves appear on the next refresh, not instant push notifications. Emoji browsing remains local and does not spend Firebase reads.

---

## Archived v5.2 validation evidence

The remainder records the earlier release's checks and limitations as originally documented. Its counts, dates, and statements about unavailable browser verification are historical; the current v5.3 results above supersede them.

### GambCord 5.2.0

Prepared **1 December 2026**.

**357 automated tests pass:** 195 backend/security tests, 87 client transport/crop/GIF tests, and 75 frontend DOM workflow tests. Additional checks exercised native Cloudflare workerd/D1/Durable Objects and native WebRTC SDP; their limits are explicit below.

## Automated suites

| Suite | Passed |
| --- | ---: |
| Existing routes, security/quota, social, and community regressions | 62 |
| Dedicated voice/group/block/migration integration | 18 |
| Account recovery and email privacy/rate limits | 18 |
| Image/GIF upload integration and races | 14 |
| Voice backend, camera signaling, mute, and block handling | 36 |
| Profile/server artwork ownership, visibility, migrations, races, and storage | 14 |
| Minecraft queue matching, access, limits, races, and revocation | 19 |
| Voice client lifecycle and four-slot negotiation | 32 |
| Authenticated chat/artwork upload client and blob-cache lifecycle | 27 |
| Crop geometry, export, validation, cancellation, and resources | 12 |
| Queue client lifecycle, late events, leases, text, and limits | 10 |
| Automatic Tenor route, parser, authentication, shared budgets, cache, and bounded failures | 14 |
| Tenor catalog/message compatibility, live-result validation, search, attribution, and URL safety | 6 |
| Frontend DOM workflows | 75 |
| **Total** | **357** |

The root `npm test` command passes **282 tests**, with zero failures/skips. It runs the actual Worker SQL against Node's SQLite adapter and the actual client transport classes with controlled adapters. Tests create real RSA signatures for Firebase-token verification. Google key, OAuth, Firestore, and account-recovery provider responses are mocked; no real account emails are sent.

Run from the project root with Node.js 24 or newer:

```sh
npm test
npm run check
```

For the frontend DOM suite:

```sh
cd qa
npm install
npm test
```

## Material behaviors verified

### Existing protection and data fallback

Authentication signatures/claims, verified email, origin checks, private server/DM isolation, role hierarchy and grant restrictions, permission changes racing writes/reads, kick/ban/timeout, immutable owner protection, friend limits, idempotent messages/reactions, storage ceilings, stable pagination, conservative quotas, Pacific/UTC resets, Firestore failure/circuit fallback, stale-snapshot repair, and absence of success acknowledgements for unsaved D1 writes remain covered.

Migration tests run additive upgrades repeatedly against prior schema data. Maximum-size bootstrap includes the new group/block state and stays below tested free D1 per-invocation and binding ceilings. No physical channels-table rebuild is required.

### New social and privacy behavior

The v4 integration suite checks dedicated channel kinds, voice-channel text rejection, friend-only group creation/addition, block and membership races, concurrent final member slots, ownership/joined limits, owner transfer and atomic transfer capacity, final-member archival, immediate revoked reads, blocked DMs, privacy revisions, redaction of shared Firebase pages, and reaction responses after block changes during mirroring.

### Uploads

Real upload routes preserve PNG/GIF bytes and canonical metadata, require verified authentication and current access, return private binary headers/CORS, enforce actual streamed bytes and dimensions, reject non-raster/type mismatches, bind files to uploader/channel/message, and deny blocked downloads. Tests inject deletion during insertion and replacement: no partial message commits, and the original attachment survives a failed replacement. Deletion/replacement reclaims file counters; pending expiry, storage limits, and concurrent final upload allowances are covered.

Client tests verify GIF preservation, static resizing cleanup, bearer headers with no URL tokens, one 401 refresh, server rate-limit propagation, stale sessions during decoding/requests/streams, automatic revocation of cached URLs after account changes, in-flight deduplication, failed request retry, empty-response rejection, stream caps, 128-entry/32 MiB cache bounds, 32 concurrent download ceiling, and authenticated pending-file deletion.

### Recovery

Tests use the actual public Worker endpoints without a Firebase token. Coverage includes required configuration/origins, fixed website redirects, identical public unknown/known/error outcomes, no public username/email disclosure, verified hash-only email indexing/reassignment, exact cooldown boundaries, hourly/daily IP/email limits, simultaneous requests for final slots, 200 global attempts, 75 password/4 username provider-call headroom, non-refunded provider failures, and bounded old-counter cleanup.

### Voice and camera

The backend and client suites check single-use/expired tickets, protocol-4 upgrade errors, explicit voice-channel gating, server/group/DM capacities, block-filtered participants and signaling, group removal, four stable media slots, camera cancellation/cleanup, simultaneous camera/screen use, server mute persisting after rejoin, microphone and screen-audio suppression, both concurrent mute/lease orderings staying connected, separate pending-ticket fences, independent allowed video, per-peer permission enforcement, signaling bounds, leases, revocation revisions, and TURN credential validation.

The client tests also cover muted entry, microphone/deafen races, a denied camera or mic leaving the call usable, media-picker cancellation after logout, deterministic initial offerer, answer-side transceiver adoption, glare, ICE batching, media cleanup, and no uncontrolled reconnection loop.

### Frontend workflows

The 75 jsdom tests exercise the actual app script. Existing gaming layout behavior, compact click-off profiles, effects/themes, right-click/keyboard menus, roles, moderation, reactions, and messaging remain covered. New checks cover file picker/paste/drop integration, lazy authenticated images, uploads tied to their original conversation, logout during upload, video-only link dialog, creating voice channels from a fresh server, group management, blocked redaction and calls, unfriend, both recovery flows, camera/screen independence, persistent media nodes, server-mute hierarchy, and displayed limits. The v5 checks add all effect choices and previews; upload/crop controls for all four artwork types; authenticated asset loading; cancel/logout cleanup; queue entry/demo honesty; matched text/voice; immutable friend targets; skip/block/leave; background navigation; and text-only continuation after leaving voice.

### Cropped artwork and gaming scenes

The artwork tests run real Worker routes and SQL. They verify pending-file ownership, exact profile/server asset scope, all seven new effect values, additive schema reapplication, permissions, private/member-only reads, shared file counters, expiry, replacement/removal, rate/storage ceilings, and atomic handling of concurrent upload deletion or membership loss. Binary reads are reauthorized after the bytes are loaded. Client tests verify the four upload routes, header-only authentication, chat/artwork cache separation, targeted cleanup, rejection before network use, and stale-session protection.

Crop tests cover source aspect ratios, pan/zoom bounds, exact export dimensions, bounded encoding attempts, type/size limits, keyboard changes, stale selections, aborts, cancellation during encoding, and canvas/image resource cleanup. They use a small DOM/canvas adapter and do not claim real browser pixel output.

All seven original SVG scenes were rendered offline through native Inkscape and visually inspected together. The artwork is distinct and detailed at banner scale. Additional renderer checks cover safe catalog normalization, legacy aliases, unique gradient IDs, idempotent avatar decoration, and absence of script, external image, or foreignObject nodes. This is static SVG rendering, not browser animation or layout verification.

### Minecraft queue

The backend tests cover verified admission, strict origin and single-use tickets, compatible random pairs, no self/double matching, block/account checks, private ephemeral text, interval/minute/day limits, retained counters across hibernation, skip and stale-match fencing, two-person voice authorization, revocation and pending ticket races, lease expiry, explicit leave, packet abuse, bounded tickets/users/connections, failed candidate lookup cleanup, and app-budget exhaustion. Ended virtual voice rooms retain a short revocation fence then clear their application storage.

The client tests cover opt-in connection, late ticket rejection after leave, a forty-message transcript bound, old-match text/end rejection, a delayed lease returning after Skip and a new match, failed renewal teardown, actionable server errors, malformed connection data, text length/cooldown, backpressure, missing welcome, and expiry without reconnect loops. A deterministic clock and newly emitted event assertions keep quota tests independent of wall-clock minute boundaries.

### Version 5.1 avatar and GIF checks

Four new DOM tests use an IntersectionObserver adapter that observes visible containers, confirming uploaded pictures are not left waiting on hidden, empty image elements. They also verify picture/fallback classes, current account images in active voice/queue snapshots, existing-message updates, and keeping unsaved crop previews local to the editor.

Five new DOM tests exercise the real GIF picker: an attributed 12-item Tenor gallery, local search/category filtering, external search link safety, caption preservation, selecting without auto-sending, source attribution in sent messages, empty/error results, keyboard focus, canceled/stale picker guards, and replacing an unsent upload. The existing GIF file-upload test now enters through Upload a GIF. Four core tests verify that each catalog item fits the existing backend GIF contract, IDs remain strings, searching is local/bounded, Unicode and hostile external-search input cannot change the destination host, and attribution comes only from exact catalog URLs.

Public Tenor sharing pages and their direct image links were inspected for the 12 starter entries. The catalog records their observed media/page URLs and dimensions; the page-reported file sizes were below 1 MiB at the time of inspection. These are live hosted links, not files redistributed in the archive. Tenor API calls are not used; official documentation confirms that service was discontinued on 30 June 2026. [Tenor announcement](https://support.google.com/tenor/answer/10455265?hl=en)

The v5.1 update left the v5 backend, schema, and voice client unchanged. Version 5.2 adds the bounded Tenor route and its quota reservation; it retains the same database schema and voice implementation. The prior artwork/queue/SDP evidence below remains useful for those unchanged components, while the new native check exercises the v5.2 production Worker directly.

### Version 5.2 automatic Tenor checks

Fourteen backend tests exercise the actual endpoint and SQL: verified authentication and allowed origins, disabled accounts, query bounds and encoding, genuine visible-markup parsing, long string IDs, exact host and source validation, recognized empty galleries versus changed/challenge pages, no forwarded credentials, no Firestore calls, per-user and shared caps, concurrent final upstream allowances, same-query coalescing, cache validation across isolate resets, stale-cache expiry, redirects/denials, provider Retry-After, and streamed byte/time bounds. A fixed per-account row prevents minute counters from accumulating one record per minute.

The six GIF utility tests cover the existing catalog/message contract and the new live-result validation. Eight additional DOM checks bring that suite to 75: automatic authenticated loading, debounced search, sanitized live selection with caption preservation and no auto-send, cancellation on close and conversation change, out-of-order response rejection, rate-limit fallback and retry cooldown across reopening, session cache reuse, and preserved stale-result labeling. Existing avatar, upload, queue, and voice DOM checks remain passing.

Ordinary unauthenticated public HTTP requests to Tenor gaming and Minecraft search pages succeeded during development; the production parser extracted 24 valid GIF results from each. The independently checked gaming page was 299,900 bytes and returned HTTP 200 without a redirect. These observations verify the current public markup, not future provider availability or permission. The integration is unsupported public-page parsing; it does not use the retired developer API, private endpoints, page keys, cookies, or access-control workarounds.

## Native Cloudflare runtime

### Version 5.2 production Worker

The actual Wrangler-bundled production entry point passed an isolated native **workerd/D1** check. All 110 existing schema statements applied without a migration. Locally signed Firebase tokens and a fixture JWK replace Google discovery; the Tenor response fixture contains only GIF anchor/image data extracted from the observed public page.

The check verifies authenticated search, origin rejection, valid GIF metadata, private response headers, cached results across accounts, cached availability after the upstream allowance is exhausted, atomic contention for the final upstream slot, the eight-per-minute account ceiling, one retained minute-counter row, and no Firestore calls. It made one fixture JWK request and two fixture Tenor requests, with no unexpected outbound requests. The health endpoint reports 5.2.0.

This check also caught an existing deployment problem: a non-handler version string was exported from the Worker entry point. The release keeps that constant module-local while retaining the health version. The direct production bundle now starts and passes in workerd without a wrapper masking its exports.

### Retained v5 artwork and queue checks

An isolated local **workerd** fixture uses the complete v5 production Worker with native D1 and both SQLite Durable Object classes. Locally signed JWTs and a fixture JWK response replace Google authentication discovery; the runtime check makes no external service calls.

The v5 run verified:

- All **110 schema statements** apply in native local D1.
- Profile avatar/banner and server icon/banner PNGs upload, save, and download with exact byte integrity, authenticated access, correct CORS, and private/no-store headers.
- Pending artwork stays private; committed server artwork requires membership; the new `ringworld` value persists and asset IDs appear in profile/queue/voice responses.
- Actual queue WebSocket upgrades match a pair privately and retain state through observed hibernation/reconstruction. Leases and text still work afterward.
- Queue text creates no permanent messages, DM channels, or conversation history.
- Skip ends the old pair and requeues the skipper; stale skip/text packets cannot affect the new match.
- Real virtual voice WebSockets require the active match, start muted, and close for both old participants after Skip or Block.
- Concurrent voice lease and Skip operations settle without a cross-object lock cycle.
- Friend requests use the ordinary API; blocking ends the match/call; an ordinary socket close ends the remaining peer's match.

The earlier v4 native baseline additionally exercised chat attachment BLOB/counter round trips, dedicated channel hibernation, camera signaling, and server-mute lease/SDP races. Those behaviors remain covered by the v5 regression suites. The v5 native check specifically exercises the new artwork and queue paths.

This verifies local Cloudflare runtime compatibility, not a live Cloudflare account deployment. The isolated native fixture is build-time tooling outside the shipped application; the repeatable Node unit/integration and DOM tests are included in the archive.

## Native WebRTC negotiation

`qa/webrtc-interop.mjs` uses pinned native `@roamhq/wrtc@0.10.0` as an optional QA dependency. The retained v4 baseline passed five scenarios: both publishers; each initial-offerer ordering with one listener; and server mute overtaking either an offer or an answer. All maintain four real transceivers, validate generated SDP against the backend, and associate microphone/screen-video/screen-audio/camera tracks correctly. The race checks caught and corrected duplicate negotiation after rollback.

To repeat on a compatible system, optionally install and run:

```sh
npm install --prefix qa --no-save --ignore-scripts @roamhq/wrtc@0.10.0
node qa/webrtc-interop.mjs
NATIVE_LISTENER=alice node qa/webrtc-interop.mjs
NATIVE_LISTENER=bob node qa/webrtc-interop.mjs
NATIVE_MUTE_RACE=offer node qa/webrtc-interop.mjs
NATIVE_MUTE_RACE=answer node qa/webrtc-interop.mjs
```

The environment-variable syntax is for POSIX shells. The app and Worker do not require this package, and no native binary is shipped.

**This does not verify decoded audio/video transport or browser capture.** The native host cannot enumerate network interfaces for ICE. These tests validate SDP, track association, and lifecycle, without claiming microphone/camera permission prompts, delivered RTP, browser playback, cross-network connectivity, or TURN success. [WebRTC specification](https://www.w3.org/TR/webrtc/)

## Packaging and configuration

All shipped JS/ES modules are syntax-checked. `npm run check` detects no private service-account material in public files and reports intentional empty/placeholder configuration. It also checks the new recovery API-key match and website origin configuration. The static frontend uses relative paths for GitHub Pages repository hosting. The v5.2 backend was bundled by Wrangler **4.168.0** in a dry run with D1, both SQLite Durable Object bindings, the retained v3 migration plus the v5 queue migration, and the new bounded Tenor settings (247.72 KiB / 58.41 KiB gzip).

## Remaining live acceptance checks

No production Firebase project, Cloudflare account, or GitHub repository was configured or deployed. Follow `SETUP.md` or `UPGRADE.md` and use your own configuration.

DOM tests do not measure CSS painting, actual screen layout, animation appearance, native media playback, or permission pickers. Visual browser verification was unavailable in the build environment. After deployment, use the two-account checklist for email delivery, IAM/CORS, upload display/crop appearance, group privacy, moderation, and deliberate Firestore fallback. Follow QUEUE-SETUP.md with two or three accounts for live matching, Skip, friend requests, blocks, and disconnections. Use the voice guide's two-device checks for microphone, camera, screen capture/audio, autoplay recovery, real networks, and optional relay behavior.

Rate limits are application reservations and have finite provider backing. Firestore fallback does not replace Firebase Authentication, D1, email capacity, Worker availability, or voice signaling. The recovery gateway does not cap direct calls to Firebase's public API.
