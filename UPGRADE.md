# Upgrade to GambCord v5.3

**Already on v5.0, v5.1, or v5.2?** Use [UPDATE-5.3.md](UPDATE-5.3.md). The voice roster, username onboarding, admin-only usage, and emoji changes require the updated Worker and website. Existing v5 databases need no new migration or API key. Automatic Tenor search from v5.2 is included.

Use this guide for DonutCord v1 or GambCord v2/v3/v4. Version 5 adds seven detailed gaming profile scenes, uploaded/cropped profile and server artwork, and a shared Minecraft matchmaking queue with temporary text and two-person voice. Version 5.2 also includes the profile-picture fix and automatic Tenor search. The database upgrade is additive: existing accounts, servers, messages, friendships, roles, and profile settings remain.

## 1. Preserve your settings and export the database

Extract the new archive into a fresh folder. Copy your real settings into the new files:

- `web/config.js`: your Firebase web configuration, `apiBaseUrl`, and polling choices.
- `backend/wrangler.toml`: the existing Worker `name`, D1 `database_name` and `database_id`, Firebase settings, allowed origins, website URL, and chosen budgets. Keep binding `DB`.
- Preserve `VOICE_ROOMS`, class `GambCordVoiceRoom`, and the existing **`v3-voice-rooms` migration tag**. Keep the new v5 queue binding and migration from this release as well.

An older deployment can keep internal names such as `donutcord-api` and database `donutcord`. Keep the same Firebase project and Worker secrets. Changing the database ID points at different data; changing the Worker name creates a different deployment.

From your old configured backend directory, make a private export:

```text
npx wrangler d1 export DB --remote --output=../../gambcord-before-v5.sql
```

Keep the export outside the repository and Pages files. It contains private chat and account data. Cloudflare also documents a [D1 export API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/).

## 2. Keep the new queue binding and migration

The supplied `backend/wrangler.toml` contains both Durable Object bindings and migrations:

```toml
[[durable_objects.bindings]]
name = "VOICE_ROOMS"
class_name = "GambCordVoiceRoom"

[[durable_objects.bindings]]
name = "MINECRAFT_QUEUE"
class_name = "GambCordMinecraftQueue"

[[migrations]]
tag = "v3-voice-rooms"
new_sqlite_classes = ["GambCordVoiceRoom"]

[[migrations]]
tag = "v5-minecraft-queue"
new_sqlite_classes = ["GambCordMinecraftQueue"]
```

Under the existing `[vars]` section, keep:

```toml
VOICE_ENABLED = "true"
MINECRAFT_QUEUE_ENABLED = "true"
UPLOAD_TOTAL_BYTES = "67108864"
```

Use the new release's complete configuration and restore your real values. Do not paste duplicate tables or a second `[vars]` section into your file. Keep an already-applied migration unchanged; the new v5 tag appends the queue class. Wrangler creates its SQLite namespace on deployment. No new Firebase collection, Firebase Storage bucket, separate matchmaking service, or extra Worker is needed.

## 3. If upgrading from before v4

Retain these v4 settings, which are already present in this release's template:

```toml
FIREBASE_WEB_API_KEY = "YOUR_EXISTING_PUBLIC_FIREBASE_WEB_API_KEY"
PUBLIC_APP_URL = "https://YOURNAME.github.io/YOUR_EXISTING_REPOSITORY/"
```

Use the same public `apiKey` as `web/config.js`. `PUBLIC_APP_URL` includes the repository path and trailing slash, with no query or fragment. Its origin must appear in `ALLOWED_ORIGINS`. An existing `/donutcord/` repository path is fine.

In Firebase Authentication, keep **Email/Password** enabled and enable **Email link (passwordless sign-in)** for verified username recovery. Keep the Pages hostname authorized. Configure the password policy for new passwords at 8–128 characters. Existing shorter-password sign-ins remain supported by the UI; review [Firebase password-policy guidance](https://firebase.google.com/docs/auth/web/password-auth) when changing an existing project's policy.

Existing users become eligible for username-recovery email after one verified sign-in through v4 or newer, which indexes a hash of their email. They can always sign in with email/password and see their own username. Firebase Spark's email-link allowance is small; GambCord's gateway allows at most four username-recovery links per UTC day. [Firebase Auth limits](https://firebase.google.com/docs/auth/limits)

## 4. Apply the schema and deploy the backend first

From the new configured `gambcord/backend` folder:

```text
npm install
npx wrangler login
npx wrangler d1 execute DB --remote --file=schema.sql
npx wrangler deploy
```

The schema creates missing tables/indexes/triggers and default records. It does not empty existing tables. Run the complete supplied schema, including the new artwork tables, even if v4 is already deployed. New effect choices live alongside the old profile table so its existing constraints do not need rebuilding.

The same Worker retains `FIREBASE_SERVICE_ACCOUNT` and optional TURN secrets. The v3 voice namespace is preserved; the v5 migration adds the Minecraft queue namespace. For the GitHub Actions route, update the complete project/configuration, retain repository secrets, run **Deploy GambCord backend**, then **Deploy GambCord website**.

## 5. Publish the complete website

For branch-based Pages, replace the published files with the complete **contents of `web/`**, preserving your real `config.js`. Include the new `effects.js`, `effects.css`, `crop.js`, `crop.css`, `queue.js`, `gifs.js`, `gifs.css`, and `tenor-gifs.js`, plus the updated `app.js`, `styles.css`, `index.html`, `voice.js`, and `uploads.js`. For the full-project Actions route, keep the `web/` folder and run the Pages workflow.

After deployment, leave old calls, hard-refresh the website, and sign in. Voice remains protocol 4; v3 clients need the newer website. Publishing only the frontend does not install artwork storage or the Minecraft queue.

Existing avatars/banners using URLs continue to display. Edit profile or server settings to replace them with uploaded and cropped files. Legacy Glow, Sparkle, and Orbit effects map to the new Neon District, High Score, and Ringworld scenes. No external game artwork downloads or additional theme configuration are required.

## 6. Check the update with two accounts

1. Confirm existing history, roles, memberships, handles, and friend relationships.
2. Open **User settings → Edit profile**. Upload a profile picture and profile banner, adjust the crop, choose a gaming scene, and **Save profile**. Verify the result from the second account in a compact click-off profile.
3. Open **Server settings → Overview**. Upload/crop a server icon and banner, then **Save server**. Confirm a normal member cannot change them and someone outside the server cannot fetch the uploaded server artwork.
4. Open **Minecraft queue** on both accounts. Choose compatible editions and **Find a player**. Confirm a two-person match, temporary text, and a voice room joined muted. Enable microphones and check real audio on two devices.
5. Select **Skip & find next**. The old voice/text match must end. The other account can search again; recent-partner avoidance means a third eligible account is useful for this test. Check **Add friend**, **Block player**, and **Leave queue** as described in [QUEUE-SETUP.md](QUEUE-SETUP.md).
6. Check chat image/GIF uploads, group membership, blocking, password/username recovery, roles, timeout, kick, ban, and server voice mute. Avoid repeating email-link tests unnecessarily because the provider allowance is small.
7. Click **GIF** in a text conversation. Confirm gaming results load automatically, then search for another subject, choose a GIF, and send it with a caption. If the picker shows the starter gallery instead, check the current v5.3 Worker deployment and the search status described in [UPDATE-5.2.md](UPDATE-5.2.md).
8. Temporarily set `FIRESTORE_ENABLED="false"`, redeploy, and confirm text/image history works in D1 fallback mode. Restore it afterward. This checks message fallback, not a Firebase Authentication or D1 outage.

Follow the [live voice checklist](VOICE-SETUP.md#8-live-acceptance-checklist) for camera, screen share, autoplay, network compatibility, and optional relay behavior.

## Operational limits

Chat images/GIFs and uploaded artwork share 1 MiB/file, 64 MiB/app, 2,000 files, and 20 upload attempts/account plus 100/app per UTC day. `UPLOAD_TOTAL_BYTES` can lower the byte ceiling. Replacing/removing committed artwork frees an unreferenced old file; unused uploads expire after an hour and are reclaimed in bounded batches on later uploads. There is no Firebase Storage or R2 dependency.

The queue defaults to 64 connected users, 256 distinct participants per UTC day, 500 matches/day, and 30 search actions/user/day with a five-second interval. A search lasts at most 10 minutes; the session lasts at most 55 minutes. Queue text is limited to 500 characters, two seconds between sends, 10/minute, 150/user/day, and 3,000/app/day. The existing API/D1 budgets can pause work before any of those limits is reached.

Use `MINECRAFT_QUEUE_ENABLED="false"` to stop new queue entry; existing sessions lose authorization on their next renewal or expire within their leases. Use `VOICE_ENABLED="false"` to pause calls. The queue's media still uses the existing WebRTC/STUN configuration and optional TURN. These are finite free allowances, not an unlimited service or a secondary provider for live calls.
