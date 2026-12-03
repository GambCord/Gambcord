# GambCord 5.3 — voice rosters, usernames, GIFs, private usage, and emojis

This update addresses five reported issues. It includes the complete v5.2 features and requires both the updated backend and website.

## What changed

- **See voice participants before joining.** Server members can see people in visible voice channels from the channel list and the voice-channel page. Looking at the roster does not join a call, request a microphone, or create a voice ticket. Hidden channels remain subject to their existing permissions.
- **Choose a username during signup.** The account form now has a username field as well as an optional display name. Usernames use 3–24 letters, numbers, or underscores and are matched without case sensitivity. Your chosen name is carried through email verification. If it is already taken, the app asks you to choose another; it does not assign a random replacement.
- **Cleaner GIF messages.** Images and GIFs keep their proportions inside the available space. The large media-label strip is removed from image/GIF messages. Tenor attribution remains in the picker, and the original media can still be opened through an accessible source action.
- **Quota information is restricted to deployment admins.** Ordinary users no longer receive app-wide quota counters or see the usage controls. Owning a community or having a moderator role does not grant deployment-admin access.
- **A richer emoji picker.** Search emoji names and aliases, browse categories, and reuse recent choices. The same catalog works in the message composer and message reactions. Recent choices are stored locally, and emoji browsing does not make Firebase or other cloud calls.

Existing accounts keep their current usernames. To change an older generated username, open **User settings → Edit profile** and update the username/handle field.

## Update an existing v5.2 installation

The **update ZIP** contains changed and new project files. It omits `web/config.js` and `backend/wrangler.toml` so your existing project settings are preserved when copying its contents into the repository.

1. Extract `GambCord-v5.3.0-update.zip`.
2. Open the `gambcord` folder inside the extracted files. Copy its contents into your existing project folder, replacing the matching project files. The repository must still contain `web/`, `backend/`, and `.github/` directly at its root.
3. If you want your account to see the usage dashboard, add the admin setting described below to your existing `backend/wrangler.toml`.
4. Commit and push the update to your existing repository.
5. Run **Actions → Deploy GambCord backend → Run workflow → main** and wait for it to succeed.
6. Run **Actions → Deploy GambCord website → Run workflow → main** and wait for it to succeed. Pages should use **Settings → Pages → Source → GitHub Actions**.
7. Open the website and hard-refresh with **Ctrl + F5**. Sign out and back in to refresh your admin capability.

For the local CLI route, deploy the updated Worker from `backend/` with `npx wrangler deploy`, then publish the complete updated `web/` directory. The backend imports the shared emoji catalog from `web/emoji-data.js`, so keep the full project layout available when bundling it.

If your frontend is connected to Cloudflare Pages, push the updated files and wait for its production deployment. The Cloudflare Worker backend still needs its own deployment. Use the existing configured frontend domain and Worker URL.

The **full ZIP**, `GambCord-v5.3.0.zip`, is for a new installation or a complete replacement. When using it for an upgrade, copy your configured `web/config.js` and `backend/wrangler.toml` into the new project before deploying. Retain the same Firebase project, D1 database, Durable Object bindings, and Worker secrets. No new database or Durable Object migration is required for an existing v5 deployment.

## Give your account access to app-wide usage

1. Open your Firebase project, then **Authentication → Users**.
2. Find your own account and copy its **User UID**.
3. In `backend/wrangler.toml`, add this under the existing `[vars]` section, replacing the example with your actual UID:

```toml
APP_ADMIN_UIDS = "YOUR_FIREBASE_USER_UID"
```

For two admins, use a comma-separated list:

```toml
APP_ADMIN_UIDS = "FIRST_FIREBASE_UID,SECOND_FIREBASE_UID"
```

4. Commit the change and deploy the backend again.
5. Sign out and back in on GambCord. The usage controls appear only when the backend identifies that account as an app admin.

Use Firebase user UIDs, not usernames, email addresses, server IDs, or the Firebase project ID. The default empty setting grants no one this capability. Keep this setting in your deployment configuration so future deployments retain it.

## Username verification and recovery

Firebase still owns passwords and email verification. GambCord creates the chosen username after the account's email is verified. Until that step succeeds, the name is not reserved. The app remembers the proposed username for that account in the same browser; on a different browser or when local storage is unavailable, a completion screen lets the person enter it again.

If the chosen username is taken or invalid, the completion screen shows the error and keeps the person signed in so they can choose another. A successful retry uses the same Firebase account. Existing accounts are not renamed by the registration endpoint.

## Voice presence and resource use

Roster viewing uses a bounded read of the current server's voice state. It does not read or write Firestore. Normal API rate limits and conservative D1 allowances still apply. The frontend polls only the server currently being viewed, pauses when the page is hidden, and backs off when the service requests it. Joining and leaving your own call update the local roster immediately.

The roster is a snapshot rather than a second call connection. Changes from other people appear on the next refresh. Expired sessions, channels the viewer cannot see, and private call information are not exposed through the server roster.

## Check the update after deployment

1. With two accounts in a server, join a voice channel from the first. Confirm the second sees the participant without joining; then leave and confirm the roster clears on refresh.
2. Create a test account with a chosen username, verify its email, and confirm the profile uses that name. Try a duplicate username and confirm the app asks for another instead of inventing one.
3. Send a portrait GIF and a wide GIF. Confirm neither sits inside an enlarged black frame and neither has the old large GIF label strip.
4. Sign in as an ordinary user, including a community owner. Confirm quota controls are absent. Sign in as a UID listed in `APP_ADMIN_UIDS` and confirm the usage dashboard is available.
5. Search the emoji picker, switch categories, insert an emoji into the middle of a draft, and add/remove a reaction. Confirm recent choices appear when reopening the picker.

Automated verification and its limits are recorded in `TEST-REPORT.md`.
