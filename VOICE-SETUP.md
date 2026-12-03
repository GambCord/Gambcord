# GambCord v5 voice, camera, and screen sharing

Server voice uses dedicated **Voice channels**: click one to join. One-to-one DMs and friend groups have a **Call** button. Calls stay in a compact dock while you browse text conversations. You can mute your microphone, deafen incoming audio, turn your camera on/off, share a screen, and leave independently of the text chat.

Minecraft queue matches also use two-person voice rooms. Choose **Minecraft queue** in navigation to find a compatible waiting player; the match joins voice muted and includes temporary text, skip, friend, and block controls. See [QUEUE-SETUP.md](QUEUE-SETUP.md).

The frontend remains a static GitHub Pages website. Voice adds a Cloudflare SQLite Durable Object to the existing Worker. It exchanges WebRTC connection information over WebSockets; the browsers send microphone audio, screen video/audio, and camera video over peer connections. Firebase still handles account sign-in, and D1 still checks membership and permissions.

## 1. Enable voice on a new installation

Follow [SETUP.md](SETUP.md) for Firebase, D1, the Worker, and GitHub Pages. Keep the complete `backend/wrangler.toml` supplied in this release, including its `VOICE_ROOMS` and `MINECRAFT_QUEUE` Durable Object bindings and both `new_sqlite_classes` migrations. Deploy the backend before publishing the new frontend.

Wrangler creates the SQLite Durable Object namespace during deployment. Do not create a separate Worker for signaling, change the D1 database, add a Firebase collection for calls, or place private voice credentials in `web/config.js`. The frontend uses the same `apiBaseUrl` as text chat.

The free default uses Cloudflare's public STUN service. No TURN API key, SMTP provider, Firebase billing upgrade, or media storage bucket is required for this default configuration.

Cloudflare supports SQLite Durable Objects on Workers Free. Its published free compute allowances are 100,000 requests and 13,000 GB-seconds per day, with separate storage allowances. This app uses hibernating WebSockets so idle signaling connections do not continuously keep an object running. These are shared account allowances, not a promise of unlimited calls. [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

## 2. Upgrade an existing GambCord installation

Use [UPGRADE.md](UPGRADE.md). Copy your real settings into the new release's config files, then deploy the new backend and website. **Uploading only `web/` does not install the voice backend.**

For terminal deployment, run from your configured `gambcord/backend` folder:

```text
npm install
npx wrangler login
npx wrangler d1 execute DB --remote --file=schema.sql
npx wrangler deploy
```

For the supplied GitHub Actions route, commit the complete updated project, run **Deploy GambCord backend**, then run **Deploy GambCord website**. The backend workflow applies the D1 schema and deploys the Durable Object migration from `wrangler.toml`.

Keep the existing Worker name, D1 database ID, Firebase project, origins, and Firebase secret. Preserve the migration entry after deployment; future Durable Object migrations must append a new tag rather than rewriting a migration that already ran.

## 3. Start a call

1. Sign into the deployed site with a verified email account.
2. In a server, choose **+ beside Voice channels** (or **Create channel → Voice**) if no voice channel exists. Click the dedicated voice channel to join. In a DM or friend group, open the conversation and click **Call**. Existing text channels remain text channels and do not start calls.
3. You join **muted**. Choose **Turn on microphone** when you want to speak, then allow the browser's microphone request. If permission is unavailable or denied, you remain connected as a listener and can try the microphone again after fixing the permission.
4. Ask the other person to click the same voice channel, or choose **Call** in that DM/group. Voice does not automatically ring other users or join them without a click.
5. Use the call dock to mute, deafen, open the call stage, or leave. Browsing another text conversation does not automatically move the active call.
6. If the browser blocks automatic sound, choose the visible **Enable audio** control. This supplies the browser gesture needed to play incoming audio.

Use headphones when testing two accounts on nearby devices; otherwise the devices can pick up each other's speakers. A participant's connection state describes this call only. GambCord does not infer that everyone in a server is currently online.

The local demo does not connect calls. It shows the voice interface and explains that a configured backend and real signed-in accounts are needed.

## 4. Use a camera and share a screen

Join a call, then choose **Camera** to request camera access. It starts only after your click and browser permission. Use the same control to turn it off. The local preview is muted and mirrored; remote participants get the ordinary camera image. Denying camera access leaves the rest of the call usable. Camera and screen sharing are independent and may run together.

For a screen share, click the screen-share control. The browser will ask you to choose an available screen, window, or tab. The other participants see the selected source in the shared-screen stage. Use **Stop sharing**, the browser's own stop control, or **Leave** to end capture.

GambCord requests a modest 720p / 15 fps screen stream and caps the sender's target video bandwidth at about 1.2 Mbps per peer. Actual capture size, frame rate, and encoding depend on browser support. A mesh room sends a separate stream to each other participant, so screen sharing to five people needs more upload bandwidth than sharing to one.

Capture audio is included only when the browser provides an audio track for the chosen source. System sound and window sound are not available on every browser or operating system. Desktop browsers generally offer more screen-capture options than mobile browsers.

Screen capture requires HTTPS or an eligible local development context, a direct user action, and a fresh browser permission prompt each time. It cannot start silently or bypass the browser picker. [Browser screen-capture requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia)

Camera capture requests a modest 720p, 15 fps stream. Actual resolution depends on the device/browser. Turning off the camera, leaving, signing out, or losing camera permission stops its tracks. GambCord does not record calls. [Camera permission requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

## 5. Permissions and moderation

Voice uses the existing channel permissions, so there is no new role-bit migration:

| Existing permission or condition | Voice behavior |
| --- | --- |
| View channel | Required to join or listen. |
| Send messages | Required to transmit microphone audio. Without it, the room is listen-only. |
| Send messages and Embed links | Both required for camera or screen video. Screen-capture audio also needs current permission to speak. |
| Server voice mute | Disables microphone and screen-capture audio in this server. Keeps listening and permitted camera/screen video available. |
| Time out members | Allows server voice mute/unmute for lower-ranked members, subject to the usual moderation hierarchy. |
| Active server timeout | Cannot join that server's voice rooms; an active call is disconnected. |
| Kicked or banned from the server | Loses access to that server's voice rooms. |
| Owner | Has the same full channel access as elsewhere in the app. |
| Direct conversation membership | Only its two participants can call. Either-direction blocking denies the call. Server timeouts do not prohibit unrelated DMs. |
| Group membership | Only current members may call; 6 simultaneous participants even though text groups support 10 members. Removal/leave revokes call access. |
| Blocking in a shared call | The blocked pair does not exchange peer signals/media in the standard client. Both may still share the room with other people. |

To server-mute someone, use their server member/profile menu or call participant menu and choose **Server mute**. The action is separate from your personal microphone mute. It persists after rejoining the call until a permitted moderator removes it. You cannot target yourself, the owner, or an equal/higher-ranked member. Removing the mute allows the target to enable their microphone; it never enables capture automatically. If a screen share was active during the mute, stop and restart sharing to request screen audio again.

The Worker verifies the Firebase account, current membership, block state, server mute, timeout state, and permissions before issuing a call ticket. Tickets are single use and expire after 30 seconds. A browser receives only a short-lived ticket for the WebSocket URL, never a Firebase sign-in token in that URL.

Calls renew their access every 45 seconds. A lease expires after at most 90 seconds without renewal. Moderation and permission changes notify the relevant signaling object so existing access can be revoked promptly; if that notification cannot be delivered, the lease bounds the remaining session. A failed permission renewal closes the standard client and stops its media tracks. Call access cannot bypass the app's D1 or API quota limits.

Server-provided peer permissions also control which received microphone, shared-screen audio/video, and camera tracks the standard client plays. A server mute updates sender and receiver permissions without dropping the listener from the room. WebRTC is peer-to-peer: the signaling service does not inspect media, and GambCord is not a centrally managed media server that can control modified clients after they exchange contact information. As with any call, a recipient can use other software to record what they receive.

## 6. Optional TURN relay for restrictive networks

STUN helps browsers discover how to make a direct connection. Some school, office, mobile, or carrier networks require a TURN relay. Without one, a call can show a failed connection even when messaging and sign-in work. [Cloudflare STUN and TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/)

The default configuration does not enable a paid relay. To add Cloudflare Realtime TURN:

1. Open Cloudflare's **Realtime → TURN** area and create a TURN key. Dashboard navigation can vary; use the [official credential guide](https://developers.cloudflare.com/realtime/turn/generate-credentials/) if necessary.
2. Copy the **TURN key ID** and its **TURN API token**. This token is separate from the Cloudflare deployment token used by GitHub Actions.
3. Open your existing Worker's **Settings → Variables and Secrets** and create two encrypted secrets named `TURN_KEY_ID` and `TURN_API_TOKEN`. Enter the corresponding values and deploy the change.
4. Alternatively, from the configured `backend` directory, use the commands below and paste each value at its private prompt.
5. Leave and rejoin any existing call. Newly issued tickets now include time-limited relay credentials when the TURN service succeeds.

```text
npx wrangler secret put TURN_KEY_ID
npx wrangler secret put TURN_API_TOKEN
```

Do not put either secret in GitHub source, `wrangler.toml`, `web/config.js`, or a message. The backend exchanges these secrets for temporary credentials that the browser can use. Returned browser credentials last one hour; the app ends an individual call session after 55 minutes so credentials are not silently used beyond that intended lifetime. Rejoin to start a fresh session.

Cloudflare currently includes **1,000 GB of monthly egress shared by Realtime SFU and TURN**, then charges **$0.05 per GB** beyond that allowance. This is separate from Workers, D1, and Durable Objects quotas. GambCord does not have an authoritative TURN billing meter or a hard account-wide relay spending cap. Review the provider's billing settings and usage if you enable TURN. Leave TURN unconfigured if you want the default without this optional usage-based service. [Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/)

The app does not force relay mode; browsers can use a direct path when one works. Removing the TURN secrets affects newly issued credentials, and existing temporary credentials can remain valid until they expire. Use Cloudflare's revoke controls if a credential must be invalidated sooner.

## 7. Free-tier protections and practical limits

| Protection | Behavior |
| --- | --- |
| Room size | Up to 6 participants in a dedicated server voice channel or group call; 2 in a DM or Minecraft match. |
| Session duration | 55 minutes, then leave and rejoin. |
| Access ticket | Single use, expires in 30 seconds, bound to a user and channel. |
| Ongoing access | Renews every 45 seconds; expires within 90 seconds without renewal. |
| Signaling | Bounded messages, batched ICE candidates, per-connection message limits, and room/server limits. |
| Audio/video | Peer streams; no Firestore document writes or D1 storage of media. |
| Microphone, camera, and screen cleanup | Leaving, signing out, a failed join, or loss of access stops local capture and closes peer connections. |
| Request budgets | Ticket/lease requests share the existing API and conservative D1 reservations. |

One participant renewing every 45 seconds uses approximately 80 voice lease requests per hour, before chat polling and other actions. An active Minecraft queue also renews its queue lease, so a matched participant can use approximately 160 combined lease requests per hour. Those renewals and their authorization checks share the app’s conservative budgets. The client does not continually retry failed calls or reconnect after an intentional moderation disconnect. This helps keep the free deployment suitable for occasional small-group calls.

The Firestore read/write safety limits and automatic D1 message fallback are retained. **Audio and video do not use the Firestore 50,000-read daily allowance.** They do use the participants' network bandwidth, the signaling service, and optional TURN egress. If the Worker, D1, Durable Objects, authentication, or network connection becomes unavailable, voice can stop even while cached messages remain visible. There is no secondary live-call provider in this release.

## 8. Live acceptance checklist

Run this after deploying with two verified test accounts. Automated tests in the archive cover the signaling protocol, authorization, lifecycle, and UI logic; they do not replace microphone, browser capture, or real-network testing.

1. Create and join the same dedicated voice channel from two separate browser profiles or devices. Confirm both participants appear and both microphones can be heard.
2. Mute one account and confirm its microphone stops arriving at the other. Deafen and confirm incoming sound stops; restore the control and check audio again.
3. Share a window or tab. Confirm the other participant can see it. If the browser offers tab/system audio, test it separately from the microphone.
4. Start both camera and screen sharing. Check separate camera and screen tiles. Stop one and confirm the other stays active. Stop sharing from the browser’s native capture indicator and check that voice/camera remain connected.
5. Browse another text channel while connected. Confirm the dock still identifies the actual call room.
6. Deny microphone permission in a fresh browser profile. Confirm the app explains the problem and supports listening without silently requesting more permissions.
7. Apply a timeout, kick, ban, or loss of channel access to the other account. Confirm the call is disconnected and a fresh join is rejected.
8. Server-mute the other account while it has microphone, screen audio, screen video, and camera active. Confirm both outgoing audio tracks stop while camera/screen video continue. Rejoin and confirm the mute persists. Remove it, then let the user explicitly enable the mic.
9. Make a voice channel read-only for a member. Confirm the member can listen but cannot use microphone, camera, or screen share. Restore permissions.
10. Start a DM call, then block the other account; it should disconnect. Test a group call and remove a member; that member should lose access. In a shared server/group call, blocking should stop only the pair’s peer connection.
11. Try the two devices on different networks. If direct calls fail, configure TURN and repeat. Verify the optional relay usage in Cloudflare's dashboard.
12. Leave or sign out. Confirm the browser's microphone/capture indicators turn off and the peer disappears from the other account.
13. Disable Firestore snapshots temporarily using the documented backup test. Confirm text chat falls back to D1 and the independent voice transport can still connect while its own dependencies are healthy.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Voice is unavailable in the local demo | Use the deployed configured app with real accounts. Demo conversations are local samples. |
| Voice setup error after a frontend upgrade | Deploy the v5 Worker, including the `VOICE_ROOMS` binding and SQLite migration. |
| WebSocket cannot connect | Confirm the API URL, HTTPS/WSS, exact allowed origin, deployment, and browser/network WebSocket access. Rejoin to get a fresh ticket. |
| Someone can listen but cannot speak/share | Check effective channel permissions, server mute, and timeout status. |
| Microphone was denied | Allow microphone access for the site in browser settings, check OS microphone privacy settings, and enable the mic again. |
| Participants are connected but silent | Check mute/deafen, system output, microphone choice in browser settings, and the **Enable audio** control. |
| Connection fails on some networks | Test with TURN configured, and verify the TURN secrets are the key's ID and API token. |
| Camera was denied or unavailable | Allow camera access in browser/OS settings and retry Camera. Verify the site is HTTPS and the hardware is available. |
| Old client / upgrade required | Publish the complete v5 website, including `app.js`, `voice.js`, and `queue.js`, then leave and hard-refresh. Protocol 4 adds a camera slot; v3 call clients are incompatible. |
| Screen button is unavailable | Use an HTTPS page and a browser with `getDisplayMedia`; mobile capture support varies. |
| Screen video works but game/system sound does not | The browser must supply capture audio for the selected source. Try a supported tab with its audio checkbox, or use microphone audio. |
| Call disconnects when the laptop sleeps or the phone locks | Background throttling or network suspension can prevent lease renewal. Rejoin after returning. |
| Call stops around 55 minutes | This release's bounded session has ended; rejoin for fresh access and relay credentials. |
| Call fails during a quota pause | Wait for the shown retry/reset. Firestore fallback cannot bypass D1, Worker, or signaling limits. |

Provider and browser documentation checked on **1 December 2026**.
