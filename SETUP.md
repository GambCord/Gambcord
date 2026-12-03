# GambCord v5.3 setup guide

This guide takes you from the download to a working chat app at an address such as `https://YOURNAME.github.io/gambcord/`.

**Already using v5.0, v5.1, or v5.2?** Follow [UPDATE-5.3.md](UPDATE-5.3.md) to update the Worker and website for visible voice rosters, chosen usernames, cleaner GIFs, admin-only usage, and the new emoji picker. Existing v5 databases need no new migration or Tenor key.

**Already deployed DonutCord or GambCord v2/v3/v4?** Follow [UPGRADE.md](UPGRADE.md) first to keep your existing accounts, Worker address, database, and history. You do not need a new Firebase project for this update.

**You need three free accounts:** GitHub, Firebase/Google, and Cloudflare. Firebase handles the account emails, so you do not need SendGrid, Resend, an SMTP server, or a paid email service. Cloudflare supplies the small backend needed to enforce shared limits and keep a second copy of chat data.

The files are prepared for deployment, but your own Firebase project, Cloudflare database, credentials, and GitHub Pages site must be configured before real people can chat. The built-in demo works before that setup.

**Choose your deployment route:** steps 6–10 use a local terminal. If you use Windows 10 or prefer to run deployment in GitHub, complete Firebase steps 3–5 and then follow [Alternative: deploy from GitHub Actions](#alternative-deploy-from-github-actions). Both routes use the same app and services.

## 1. Try the app first

Extract the complete ZIP into an ordinary folder. On Windows, run `START-PREVIEW.bat`. Alternatively, install the current Node.js LTS release from [nodejs.org](https://nodejs.org/) and run this command from the extracted `gambcord` folder:

```text
node scripts/preview.mjs
```

Open the local URL printed in the terminal, then choose **Explore the demo**. The demo lets you try the layout and chat controls without creating cloud accounts. It is a local simulation, not a connection to other users.

Do not open `web/index.html` by double-clicking it. JavaScript modules need the local preview server or an HTTPS host such as GitHub Pages.

## 2. Understand the two parts

| Part | Where it runs | What you configure |
| --- | --- | --- |
| Website | GitHub Pages | `web/config.js` |
| Backend | Cloudflare Worker and D1 | `backend/wrangler.toml`, database binding, Worker secret |
| Accounts and recent snapshots | Firebase | Authentication, Firestore, and service-account permission |

GitHub Pages serves static files; it cannot run the trusted backend itself. The Worker checks every chat request and enforces the shared daily budget. Restricting requests only in browser JavaScript would let anyone bypass the limit by changing the JavaScript.

The browser signs into Firebase, then sends its Firebase ID token to your Worker. The Worker verifies that token and that the email is verified. Server/channel membership, roles, channel permissions, bans, and timeouts are checked in D1 before private data is returned or changed. Public Firestore access stays disabled.

## 3. Create a Firebase project

1. Open the [Firebase console](https://console.firebase.google.com/) and create a new project, such as `GambCord`.
2. Keep the project on the **Spark** plan. You do not need to connect billing for this app. Google Analytics is optional and is not required by GambCord.
3. In the project overview, choose the web-app icon **`</>`**, register an app named `GambCord`, and find its Firebase configuration object. You do not need Firebase Hosting.
4. Keep that configuration available for step 9. It contains `apiKey`, `authDomain`, `projectId`, `messagingSenderId`, and `appId`. Some projects also show `storageBucket` or `measurementId`; GambCord does not use them.

The Firebase web `apiKey` is intended to appear in browser code. It is not the private service-account key used later. The security boundary for chat data is the Worker plus the closed database rules, not hiding this public config.

### Enable email/password accounts

1. Open **Authentication**. In the current console it may be grouped under **Security**.
2. Choose **Get started** if necessary, then open **Sign-in method**.
3. Enable **Email/Password** and save.
4. Also enable **Email link (passwordless sign-in)**. Normal accounts still use email/password; this enables the verified username-recovery link.
5. Under **Authentication → Settings → Authorized domains**, add your GitHub Pages hostname, such as `YOURNAME.github.io`. Enter the hostname only: no `https://` and no `/gambcord/` path.
6. For local testing, also add `localhost`. New Firebase projects no longer necessarily include it automatically. Remove this development domain later if you do not need local sign-in.
7. Under **Authentication → Templates**, change the sender name to `GambCord` if desired. Keep Firebase’s default email action handler; the username link continues back to your configured website.
8. Under Authentication settings, configure the password policy in enforcement mode for new passwords: minimum **8**, maximum **128** characters. The UI uses the same signup limits. Existing users can still enter a shorter old password to sign in; review Firebase’s existing-user policy behavior before tightening a live project.

Firebase sends the verification and reset messages. No email password or SMTP key belongs in the website. The free email allowance is finite: at the time this guide was checked, Spark allowed 1,000 verification emails/day and 150 password-reset emails/day. Email-link sign-in permits only **5 emails/day** on Spark. GambCord’s gateway reserves at most **75 password-reset attempts and 4 username-link attempts per UTC day**, leaving some headroom. Verification emails use Firebase’s built-in provider controls. [Firebase password authentication](https://firebase.google.com/docs/auth/web/password-auth) · [Authentication limits](https://firebase.google.com/docs/auth/limits) · [Authorized-domain troubleshooting](https://firebase.google.com/docs/auth/faq-and-troubleshooting)

## 4. Create and lock down Firestore

1. In your Firebase project, open **Firestore Database** (sometimes under **Databases & Storage**) and choose **Create database**.
2. Choose **Standard edition**, the default database named **`(default)`**, and a suitable location. This app is configured for that default database.
3. Start in **production mode**.
4. Open the database's **Rules** tab.
5. Replace the rules with the complete contents of `backend/firestore.rules`, then click **Publish**.

The supplied rules deny direct reads and writes:

```text
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

That is intentional. The browser must go through the Worker so it cannot bypass the shared limiter. The Worker uses a Google service account, whose access is governed by IAM rather than these client rules. Do not switch to test-mode rules to fix a setup problem. [Firestore REST authentication](https://firebase.google.com/docs/firestore/use-rest-api)

No manual collections or composite indexes are required. The Worker creates its recent-message snapshots as chats are used.

## 5. Create a restricted Firebase service account

This is the private credential that lets your Worker update Firestore. It must stay out of the GitHub repository and out of `web/config.js`.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select the same project ID as your Firebase project.
2. Open **IAM & Admin → Service Accounts → Create service account**.
3. Name it `gambcord-worker`.
4. Grant the role **Cloud Datastore User**, whose role ID is **`roles/datastore.user`**. This is the data read/write role Firestore documents for service accounts. Do not grant project Owner or Editor.
5. Finish creating the service account. Open it, go to **Keys**, choose **Add key → Create new key → JSON**, and download the JSON file.
6. Store the downloaded JSON outside the extracted project folder and outside every Git repository. You will use its file path in step 8.

If your Google account is managed by a workplace or school, its administrator may prohibit service-account keys. This deployment method then needs an approved alternative from that administrator; changing the app's JavaScript cannot bypass that policy.

[Firestore IAM roles](https://firebase.google.com/docs/firestore/security/iam) · [Firestore server setup](https://firebase.google.com/docs/firestore/quickstart-server)

## 6. Create the Cloudflare backend and database

Current Wrangler supports Windows 11, macOS 13.5+, and Linux with glib 2.35. If your computer is on Windows 10, use the GitHub Actions alternative rather than relying on unsupported local Wrangler behavior. The static website itself runs in a normal modern browser. [Wrangler system requirements](https://developers.cloudflare.com/workers/wrangler/install-and-update/)

1. Create a free account at [Cloudflare](https://dash.cloudflare.com/). You do not need to buy a domain. Use the **Workers Free** plan.
2. Install the current Node.js LTS release if you have not already. Close and reopen your terminal after installing it.
3. Open a terminal in the extracted `gambcord/backend` folder. In Windows File Explorer, open that folder, click the address bar, type `cmd`, and press Enter.
4. Run:

```text
npm install
npx wrangler login
```

The login command opens your browser. Sign into Cloudflare and authorize Wrangler, Cloudflare's deployment tool.

5. Create the database:

```text
npx wrangler d1 create gambcord
```

The command prints a database ID. Keep that output available for the next step. This database stores the chat journal and membership information, so use this same database for later deployments of the same app.

PowerShell users can use `npm.cmd` and `npx.cmd` instead of `npm` and `npx` if Windows blocks the `.ps1` launcher. You do not need to change the computer's execution policy just to run these commands.

[Cloudflare D1 getting started](https://developers.cloudflare.com/d1/get-started/)

## 7. Edit the Worker configuration

Open `backend/wrangler.toml` in a text editor. Replace the placeholders while keeping the file's existing structure.

| Setting | Value to enter |
| --- | --- |
| `name` | `gambcord-api`, or another Worker name you prefer. |
| `FIREBASE_PROJECT_ID` | The exact Firebase project ID, not its display name. |
| `FIREBASE_WEB_API_KEY` | The same public `apiKey` from the Firebase web configuration; needed by the recovery gateway. |
| `PUBLIC_APP_URL` | Full published website URL, e.g. `https://YOURNAME.github.io/gambcord/`; include the repository path, no query/fragment. |
| `UPLOAD_TOTAL_BYTES` | Keep `"67108864"` for 64 MiB shared by chat images/GIFs and profile/server artwork, or lower it. |
| `ALLOWED_ORIGINS` | `https://YOURNAME.github.io` for the public app. |
| `APP_ADMIN_UIDS` | Comma-separated Firebase Authentication user UIDs allowed to see app-wide usage. Keep `""` until you have an account to add. Community owners and moderators do not get this access automatically. |
| D1 `binding` | Keep `DB`. |
| D1 `database_name` | Keep `gambcord`, matching the database you created. |
| D1 `database_id` | The ID printed by `wrangler d1 create`. |
| Voice Durable Object | Keep `VOICE_ROOMS` with class `GambCordVoiceRoom` and the existing `v3-voice-rooms` migration. |
| Queue Durable Object | Keep `MINECRAFT_QUEUE` with class `GambCordMinecraftQueue` and the new `v5-minecraft-queue` migration. Both use `new_sqlite_classes`; Wrangler creates the namespaces during deployment. |
| `MINECRAFT_QUEUE_ENABLED` | Keep `"true"` to enable the global Minecraft queue. |
| `VOICE_ENABLED` | Keep `"true"` to enable voice, camera, and screen sharing. |
| `TENOR_SEARCH_ENABLED` | Keep `"true"` for automatic Tenor search. No Tenor key is needed; `"false"` keeps the starter gallery and upload option available. |
| `TENOR_SEARCHES_PER_DAY` / `TENOR_FETCHES_PER_DAY` | Keep `"2000"` search requests and `"500"` upstream page fetches per app/UTC day, or lower them. The built-in ceilings cannot be raised with these settings. |

For local testing as well as GitHub Pages, make the origins a comma-separated list. Use the exact origin printed by the preview server, including its port, for example:

```text
ALLOWED_ORIGINS = "https://YOURNAME.github.io,http://localhost:4173"
```

An **origin** contains the protocol, hostname, and optional port. It does not include a path or trailing slash. `https://YOURNAME.github.io/gambcord/` is the website address, but `https://YOURNAME.github.io` is its origin.

Keep `FIRESTORE_ENABLED = "true"` and the supplied default limits for the first deployment. The code checks sign-in and membership even when an origin is allowed; CORS is not a replacement for those checks.

To give your account access to the usage dashboard, first create and verify it on GambCord. In **Firebase → Authentication → Users**, find that account and copy its **User UID**. Set the following under the existing `[vars]` section of `backend/wrangler.toml`:

```toml
APP_ADMIN_UIDS = "YOUR_FIREBASE_USER_UID"
```

Use a comma-separated list for more than one deployment admin, for example `"FIRST_FIREBASE_UID,SECOND_FIREBASE_UID"`. Use Firebase user UIDs, not usernames, email addresses, server IDs, or the Firebase project ID. Redeploy the backend, then sign out and back in on GambCord. The default empty value grants nobody access to these controls. Keep the value in your deployment configuration so subsequent deployments retain it.

Initialize the remote database from the supplied schema:

```text
npx wrangler d1 execute DB --remote --file=schema.sql
```

The `--remote` flag matters. Without it, you would initialize a local test database rather than the live database.

## 8. Deploy and add the private credential

From the same `backend` folder, deploy the Worker:

```text
npx wrangler deploy
```

If Cloudflare asks you to choose a `workers.dev` subdomain, follow its prompt. Copy the HTTPS Worker URL Wrangler prints, such as `https://gambcord-api.YOURSUBDOMAIN.workers.dev`.

Now upload the service-account JSON into a private Worker secret using the included helper. Supply your own downloaded file's path:

```text
node import-firebase-secret.mjs "C:\Users\YourName\Downloads\gambcord-worker-key.json"
```

On macOS/Linux, use the corresponding path, for example:

```text
node import-firebase-secret.mjs "/Users/yourname/Downloads/gambcord-worker-key.json"
```

The helper reads the file and feeds it to Wrangler without putting the key itself in your command history. The secret is named **`FIREBASE_SERVICE_ACCOUNT`**. Check the command's result for success. Keep the original key in secure storage; do not upload it to GitHub, paste it into chat, or put it in the website.

If you prefer the Cloudflare dashboard, open **Workers & Pages → your Worker → Settings → Variables and Secrets**, add a value of type **Secret** named `FIREBASE_SERVICE_ACCOUNT`, and paste the complete JSON file into that secret value. Save/deploy the change. Do not create it as an ordinary plaintext variable.

Open your Worker URL followed by `/health`. It should return JSON rather than a GitHub page or a browser error. This only checks that the endpoint is reachable; the two-account test in step 11 checks the complete setup.

[Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

## 9. Configure the website

Open `web/config.js`. Fill in the public Firebase web configuration from step 3 and your Worker URL:

```javascript
export default {
  appName: "GambCord",
  firebase: {
    apiKey: "YOUR_FIREBASE_WEB_API_KEY",
    authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
    projectId: "YOUR_PROJECT_ID",
    messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
    appId: "YOUR_FIREBASE_WEB_APP_ID"
  },
  apiBaseUrl: "https://gambcord-api.YOURSUBDOMAIN.workers.dev",
  pollIntervalMs: 10000,
  idlePollIntervalMs: 30000
};
```

Copy the exact Firebase values rather than guessing them. Keep the Worker URL free of `/v1` and a trailing slash. The app adds its API paths automatically.

The public config does not contain passwords or the service-account JSON. The website uses Firebase's browser authentication SDK and sends chat requests to the Worker; it does not directly connect to Firestore.

## 10. Upload to GitHub Pages

1. Sign into [GitHub](https://github.com/) and create a repository named `gambcord`.
2. Select **Public** if you are using GitHub Free; free Pages publishing is available for public repositories.
3. In the repository, choose **Add file → Upload files**.
4. Upload the **contents of `web/`**, including `index.html`, `styles.css`, `app.js`, `config.js`, and the assets folder. `index.html` must be at the repository root, not inside another `web` or `gambcord` folder. Include `.nojekyll` if your file picker displays it.
5. Commit the files to `main`.
6. Open **Settings → Pages**.
7. Under **Build and deployment**, choose **Deploy from a branch**.
8. Select branch **`main`**, folder **`/ (root)`**, and save.
9. Wait for GitHub to show the published URL. Open it when the Pages build has finished.

The normal project URL is `https://YOURNAME.github.io/gambcord/`. Relative asset paths in this package support that repository subfolder. No custom domain or paid hosting is required.

The backend source can remain on your computer; it runs on Cloudflare, not GitHub Pages. The simple upload route needs only the `web/` contents. Never upload the service-account JSON, `.dev.vars`, `.env` files, database exports, or other secrets.

[GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) · [About GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)

## 11. Test with two accounts

1. Open the published website and choose **Create account**. Enter your chosen username, optional display name, email, and password, then check your email, including the spam folder. Usernames allow 3–24 letters, numbers, or underscores.
2. Follow the verification link. Return to GambCord and refresh verification using the on-screen control. Sign out and back in if the browser still has the older unverified sign-in token.
3. Confirm your profile shows the username you chose. It is registered after verification; if it is taken, the completion screen asks you to choose another without creating a second account. This is the name another user enters when starting a direct message. Existing users can change it through **User settings → Edit profile**.
4. Create a server and send a message in its first channel.
5. Create an invitation and copy its link.
6. Open a private/incognito browser window, create a second account using another email, verify it, then use the invitation to join.
7. Send messages from both accounts, edit and delete a message, and check that both windows update.
8. Try a direct message by entering the other account's handle.
9. To view app-wide usage, add your own Firebase Authentication user UID to `APP_ADMIN_UIDS` under `[vars]` in `backend/wrangler.toml`, deploy the backend, and sign in again. Only these deployment admins see the usage/status controls and detailed counters. Ordinary users and community owners do not receive app-wide quota data.
10. Create a **Voice** channel from the server’s channel controls. Open it from the first account and choose **Join voice**. Confirm the second account can see that participant in the channel list and voice-channel page without joining. Then join from the second account. Microphones start muted; turn them on explicitly. Test cameras, screen sharing, and server mute using [the full voice checklist](VOICE-SETUP.md#8-live-acceptance-checklist).
11. Upload an image and GIF. Click **GIF** to check automatic Tenor results, type another search, choose a GIF, and send it with an optional caption. Create a friend group and test block/unfriend. On sign-out, test one password reset and one username-recovery link; the free username-link allowance is small.

Both accounts must use the same published website and Worker. The demo is separate from these live accounts.

## Use the new community features

### Friends and clickable profiles

Open **Friends** from the home button in the left rail. Add someone using their exact profile handle. They must already have created a live account on the same GambCord deployment. The recipient opens their pending requests and accepts or declines; the sender can cancel an outgoing request. Use **Unfriend** from a friend’s profile or menu to remove that relationship later. Unfriending keeps chat history and does not prohibit future DMs. Limits are 100 friends, 30 outgoing requests, and 50 incoming requests per account.

Click a person's avatar in a conversation, member list, or friend list to open a compact profile card beside it. The card stays within the viewport; click outside, press Escape, or use its close button to dismiss it. You can see their public bio, avatar, banner, effect, and handle, then add them as a friend or start a direct conversation. Their email address is never displayed. Existing DMs and starting a DM by exact handle do not require an accepted friendship.

Open your own profile/settings to edit your name, handle, bio, uploaded avatar, uploaded banner, color, and effect. Choose **Upload profile picture** or **Upload profile banner**, select a still image, drag it into position, adjust zoom, and confirm the crop. Save the profile to publish the uploaded artwork. The same upload-and-crop controls appear for server icons and banners in server settings; changing those requires **Manage server**. Use the remove control to return to the generated appearance.

The crop editor supports mouse/touch dragging, zoom and position sliders, reset, cancel, and keyboard controls. It accepts PNG/JPEG/WebP sources up to 20 MiB and 60 megapixels and exports an image up to 1 MiB. Avatar/icon crops are square at 512 × 512; profile banners are 3:1 at 1,200 × 400; server banners are 16:9 at 1,280 × 720. GIFs remain supported in chat, but are not accepted by this still-image crop editor. The source stays in your browser; only the exported crop is uploaded. Select the original file again if you want a different crop later.

Choose a scene in the effect gallery: **Ringworld** (Halo-inspired orbital ring and visor display), **Los Santos** (GTA V-inspired skyline/searchlight), **Vice Nights** (GTA VI-inspired palms, sunset, and neon road), **Overworld** (Minecraft-inspired islands/portal), **Neon District** (cyberpunk towers/rain), **Midnight Run** (racing lights/road), or **High Score** (arcade cabinet/pixel art). **Clean** turns the scene off. Legacy Glow, Sparkle, and Orbit preferences map to Neon District, High Score, and Ringworld. Uploaded banners remain visible under the effect treatment; the profile stays a compact click-off popout. Animations respect reduced-motion preferences.

Committed profile artwork is visible to other verified GambCord users, like public profile information; it is not private chat media. Server artwork requires current server membership. A new unsaved artwork upload is visible only to its uploader for one hour. Replacing/removing artwork frees the old unreferenced file, and canceling an editor cleans up new pending uploads when the connection permits.

### Groups, blocks, and recovery

In **Friends**, choose **New group**, enter a group name, and select accepted friends. A group supports 10 members including you. The owner can rename it, add accepted friends, or remove members from **Group details**. Members can leave. If the owner leaves, ownership goes to the oldest remaining member with an available owned-group slot; the last departure archives the group. If every remaining member already owns 5 groups, the owner must free an ownership slot or remove members before leaving. Accounts may own 5 and join 20 groups. Removed members immediately lose API access; active calls receive revocation and remain bounded by their access leases.

Choose **Block** on a profile or right-click menu to stop direct messages, calls, friend requests, and new group invitations in either direction. Blocking also removes an existing friendship/request. **Friends → Blocked** lists blocked users and supports **Unblock**. Shared servers and existing groups remain shared: messages from people you blocked are redacted for you, their uploaded images are denied, and the standard voice client does not connect your media to theirs. Blocking is personal privacy; it does not kick or ban someone. Unblocking does not restore friendship automatically.

Use **Forgot password?** or **Forgot username?** on the sign-in screen. Password recovery emails a reset link. Username recovery emails a sign-in link to a known registered address; completing that link proves access to the email, signs in, and reveals only that account’s handle. Open the link in the same browser when possible. On another device, enter the matching email when prompted; it is never placed in the link’s query string. Existing users need one verified v4 sign-in before their email hash is indexed for username recovery. Ordinary email/password sign-in does not need a username and remains the simplest way to view it.

Recovery limits are enforced in the Worker: 60 seconds per email, 3/email/hour and 5/email/day, 5/IP/hour and 10/IP/day, and 200 attempts across the app/day. Password and username requests share the identity counters. Provider attempts are capped separately at 75 reset emails and 4 username links/day; failed provider attempts still count. Recovery responses are generic and do not disclose whether an account exists. If delivery is unavailable or the daily mail allowance is used, no email is promised. Check spam, wait for the shown cooldown, and avoid repeatedly requesting links.

Firebase’s public client API can be called outside this app. The gateway limits GambCord’s recovery endpoint; Firebase’s own limits and anti-abuse controls govern direct provider calls. An app limiter cannot guarantee an account-wide cap on all Firebase email activity. [Email-link authentication](https://firebase.google.com/docs/auth/web/email-link-auth) · [Firebase Auth limits](https://firebase.google.com/docs/auth/limits)

### Character limits

| Field | Limit |
| --- | --- |
| Username/handle | 3–24 characters; letters, numbers, underscore |
| Display name | 1–40 characters |
| Bio | Up to 300 characters |
| New password | 8–128 characters; also enforce through Firebase’s password policy |
| Message | Up to 2,000 characters |

Passwords go directly to Firebase Authentication through its SDK. The Worker does not receive or store them. Public profile text is validated in the UI and backend.

### Roles, moderators, and channel permissions

As the server owner, open the server menu and its role controls. Create a role, choose its color and position, then enable the permissions it needs. The **Moderator** preset provides a starting point; review its choices before assigning it. Add the role to a member through their member/profile menu.

Higher role positions outrank lower positions. `@everyone` is position zero and applies to every member. Other positions range from 1 to 99. The owner sits above the role hierarchy. There are at most 20 roles including `@everyone` and at most 10 assigned roles per member.

| Permission | What it enables |
| --- | --- |
| View channel | See and read the channel. |
| Send messages | Post and edit your messages. |
| Add reactions | Add/remove your standard emoji reactions. |
| Embed media | Upload images/GIFs or embed supported video links; enables camera/screen video together with Send messages. |
| Manage messages | Delete other people's messages in accessible channels. |
| Manage channels | Create channels and edit channel permission overrides. |
| Manage roles | Create/edit/assign roles below your own highest role. |
| Kick members | Remove a lower-ranked member from the server. |
| Ban members | Remove a lower-ranked member and block rejoining; view/manage bans. |
| Time out members | Apply timeouts and server voice mute to lower-ranked members. |
| Manage server | Edit server name, icon, color, and banner. |
| Create invites | Generate/reuse server invitation links. |

A role manager cannot grant permissions they do not already have, create or assign an equal/higher role, change their own role assignments, or change the owner's roles. A moderator cannot target themselves, the owner, or someone with an equal/higher highest role. These rules are checked by the backend.

Open a channel's menu to configure **Permissions**. Overrides apply to roles for the first four permissions above. Leave a choice inherited to use the existing role value. The everyone override applies first; matching custom-role overrides follow, with their aggregated allows taking precedence over their denies. The owner bypasses overrides.

For a private staff channel: deny **View channel** for `@everyone`, then allow it for your staff role. For a read-only announcements channel: allow viewing but deny **Send messages** for `@everyone`, and allow sending for an announcement/staff role. Members who cannot view a channel receive no channel entry or messages from the API. Channel managers also cannot change equal/higher-role overrides or grant capabilities they lack, including by removing a denial.

### Kick, ban, and timeout

Open a member's menu or right-click their avatar. Available actions depend on your permissions and relative role position.

- **Kick** removes current membership and assigned roles. The person may return using a valid invitation.
- **Ban** removes membership and blocks invitation rejoining. Open the server's ban list to unban; unbanning does not automatically rejoin the person. A server supports 100 active bans; unban an older entry before adding another when full.
- **Timeout** accepts a duration up to 28 days and an optional reason. The person can still read allowed channels, but cannot send, react, edit/delete messages, or use server management actions until it expires. Other servers and DMs are unaffected.
- **Remove timeout** restores the member's ordinary permissions immediately.
- **Server mute / Remove server mute** stops/restores permission to transmit microphone and shared-screen audio in this server. The person stays in the call as a listener; camera/screen video stay governed by media permissions. Server mute persists after rejoining the call. Unmuting does not switch their microphone on automatically.

The server header/member sidebar shows the member count. It is a membership count, not an online-presence count. Reopen the server or use its refresh control to get recent membership and role changes.

### Image/GIF uploads, videos, and reactions

Use **Upload image** beside the composer to choose a file. Click **GIF** to automatically load gaming GIFs from Tenor. Type a search or choose a category; the picker waits briefly after you stop typing before requesting results. Select a GIF, add an optional caption, and send the message. Selecting a result alone does not send it. **Upload a GIF** opens the existing GIF file picker. You can also paste an image from the clipboard or drop a supported file into a text conversation. Each message has one attachment; remove the preview to choose another.

Live search uses your existing Worker to read public Tenor search pages, with caching, short-query checks, and server-enforced limits. It makes no Firestore reads or writes and needs no Tenor key. The local demo uses the included 12-item starter gallery; signed-in live search needs the configured Worker. Deploy the v5.3 backend and website together for this release. The starter gallery also remains available, clearly labeled, if Tenor search is unavailable or a limit is reached. **Browse more on Tenor** opens Tenor’s website in another tab.

Google discontinued Tenor’s public API on 30 June 2026. The new search route is an unsupported public-page integration whose format or availability can change; it does not use a secret key or a replacement official API. The Worker stops on denied, redirected, malformed, or timed-out responses rather than bypassing them. Review [Tenor’s terms](https://tenor.com/legal-terms) before operating the feature. [Official Tenor announcement](https://support.google.com/tenor/answer/10455265?hl=en)

Only the search phrase is sent to Tenor by the Worker; GambCord does not forward Firebase tokens or account IDs. Result GIFs load directly from `media.tenor.com`, which receives ordinary browser requests, including the viewer’s IP address. Sending a chosen GIF uses the normal chat-message limits and does not upload its bytes to GambCord.

| Type | Accepted input |
| --- | --- |
| GIF | Choose a Tenor search result or starter GIF, or upload an animated `.gif` file up to **1 MiB**. Animation is preserved; larger uploaded GIFs must be reduced beforehand. |
| Static image | Upload PNG, JPEG, or WebP. The browser can resize larger static sources (up to 20 MiB) toward 1 MiB and 1,920 pixels on the longest side when its image APIs support it. |
| Video | Use **Video link** with YouTube/Vimeo or a direct HTTPS `.mp4`/`.webm` URL. Video files are not uploaded. |

The server checks file headers, declared MIME, bytes, and dimensions: accepted uploads are at most **1 MiB**, **8,192 pixels on either side**, and **20 megapixels**. Header validation is not a full image decoder or malware scanner. SVG, HTML, and other document types are rejected and image responses use fixed raster MIME types and `nosniff`.

The app stores image bytes in D1 with a **64 MiB total / 2,000-file ceiling**, whichever comes first. Valid upload attempts are limited to **20 per account and 100 across the app per UTC day**. Delete or replace old image messages to free file storage; ordinary chat message placeholders remain. Unsent images expire after one hour. Each new upload reclaims up to 5 expired/archived chat files plus 5 expired or unreferenced artwork files. Chat attachments and profile/server artwork share the same storage and daily upload allowances. Files belonging to fully archived groups are reclaimed through the same bounded cleanup. There is no background garbage-collection bill or automatic unlimited storage.

Members fetch image bytes through the authenticated Worker. The UI displays session-bound blob URLs and loads images near the viewport. Pending uploads are visible only to their owner; committed files require current conversation access. Media permissions, timeouts, blocks, and membership checks still apply. URLs do not contain Firebase tokens. No Firebase Storage, R2 bucket, GIF search key, or paid upload provider is required.

Tenor gallery GIFs load from their public Tenor media URLs and use normal message/media permissions without consuming upload storage. Old image/GIF link messages and previously saved avatar/banner links continue to display. Profile and server editors now use upload-and-crop controls. Existing external hosts still receive browser requests for their old links; replacing the artwork with an upload removes that dependency.

Images and GIFs keep their natural proportions within the message width and height limit. Successful GIFs have no large media-label strip or added black padding. Tenor attribution remains in the GIF picker; the media source remains available through the image link. Uploaded files have a compact download action.

Use the emoji button beside the composer to search 218 emoji by name or alias, browse eight categories, or choose a recent emoji. The same picker is used for message reactions. Recent choices are stored on this device for the signed-in account, with at most 24 remembered choices; browsing emojis makes no cloud requests. Click a message’s reaction control or right-click menu to react. A message supports 8 emoji types. Reaction changes share the two-second content cooldown.

YouTube/Vimeo players are built from validated identifiers; arbitrary iframe/JavaScript code is rejected. Direct video sources must permit embedding. [YouTube embedded players](https://developers.google.com/youtube/player_parameters)

### Minecraft voice queue

Choose **Minecraft queue** in the navigation. Select Java, Bedrock, or either edition and join the queue. You are paired with one randomly selected compatible waiting user on this GambCord deployment, excluding blocks and recent partners. The matched card includes voice, temporary text chat, **Skip**, **Add friend**, **Block**, and **Leave**. You join voice muted; enable your microphone when ready. Exchange your Minecraft username/server details in the temporary text chat and join the game yourselves. The app does not launch Minecraft or connect to its servers.

Skipping ends the old voice/text match before searching again. The other player can choose to find another partner. Adding a friend sends an ordinary request; they still need to accept. Leave/sign-out closes the queue and its active call. Browser voice still depends on network compatibility and optional TURN. The local demo can show the queue interface but cannot match real users. Follow [QUEUE-SETUP.md](QUEUE-SETUP.md) for deployment, exact limits, and testing.

### Themes, profile effects, and menus

Open user settings to choose a theme preset or customize the theme's color values. Export a theme as JSON to share it, and import compatible JSON to apply one. These are validated color settings, not arbitrary CSS or script. Themes are stored in that browser; profile effects and profile/banner choices are saved to the account.

Right-click messages, channel entries, server icons, or member avatars to open the relevant context menu. Visible menu buttons provide the same actions for touch devices and keyboard users. Press Escape to close a menu; dialog focus stays inside the open dialog.

## How quota protection and fallback work

Voice, camera, and screen sharing have their own complete guide in [VOICE-SETUP.md](VOICE-SETUP.md). Voice rooms use the existing Worker plus SQLite Durable Objects, with media sent over WebRTC peer connections. They do not put audio/video or signaling into Firestore. Call tickets and permission renewals still share the API/D1 budgets below. Minecraft matchmaking and temporary text use a separate hibernating Durable Object, not Firestore snapshots. Queue admission, authenticated renewals, matching/block checks, and text sends reserve API/D1 work; media remains on WebRTC peer connections. The voice guide explains channel permissions, 6-person rooms, the 55-minute session limit, optional relay credentials, browser support, and live testing.

### Conversation updates

The open conversation refreshes approximately every 10 seconds while you are active and every 30 seconds while idle. Hidden tabs pause. Open **Friends** or the direct-message view, or choose **Refresh conversations** to discover a new direct conversation. Click a community again to refresh its channels and members. This release does not show unread counts or online presence.

When a conversation changes, the latest page replaces older pages you previously loaded. This prevents an edited or deleted older message from lingering as current. Choose **Load older messages** again to reopen that history.

### GIF search limits

Opening the GIF picker requests gaming results automatically. Typing a search waits 550 milliseconds after the last edit and requires at least two characters; an empty search uses the selected category’s default, with gaming for **All GIFs** and **Gaming**. Search phrases are limited to 80 characters and a response contains at most 24 GIFs. Repeated results can be reused from the session cache, while the Worker caches public metadata for 15 minutes and retains it for up to 24 hours as a labeled cached fallback. Edge caches are local to each Cloudflare data center; they are not a single global cache. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

The Worker enforces 8 GIF searches/account/minute, 100/account/UTC day, and 2,000/app/UTC day. At most 500 actual Tenor page fetches are allowed across the app per UTC day. These limits use shared D1 counters and still sit inside the ordinary API/D1 safety budgets. Rejected requests still have ordinary Worker/D1 overhead. The Worker caps each upstream page at 512 KiB and six seconds, and pauses new upstream fetches for at least 60 seconds after a failure. The app does not poll for GIFs, scrape additional pages, or automatically retry in the background.

GIF discovery does not spend Firestore document reads. Worker cache hits avoid another Tenor page fetch but still perform authentication and D1 rate-limit accounting. Sending a chosen result uses the same message storage, permissions, and send rate as any other message. Set `TENOR_SEARCH_ENABLED="false"` and redeploy the Worker to stop new live searches while preserving the starter gallery and file uploads. The `TENOR_SEARCHES_PER_DAY` and `TENOR_FETCHES_PER_DAY` settings can lower the app-wide limits.

### Shared data budgets

Firebase's commonly quoted **50K** is **50,000 document reads/day** for Firestore Standard, not a universal pool of Firebase credits. Its free allowance also includes 20,000 writes/day, 20,000 deletes/day, 1 GiB of stored data, and 10 GiB of outgoing data/month. The daily quota resets around midnight Pacific time. [Firestore quota reference](https://firebase.google.com/docs/firestore/quotas)

GambCord uses several protections together:

- The Worker reserves each Firestore operation against a shared database counter before making it. The defaults stop scheduling app reads at 40,000/day and writes at 15,000/day.
- The latest 30 messages are kept in one bounded Firestore snapshot for each channel. Reading that current snapshot costs one document read rather than 30 individual message reads.
- The browser polls only the selected conversation, pauses when hidden, slows down when idle, and sends its last known revision. If that revision is unchanged, the Worker avoids a Firestore read.
- Message sends, edits, deletes, and reaction changes share an allowance of one action per two seconds, ten per minute, and 150 per UTC day per account. Messages are at most 2,000 characters.
- API requests have a per-account limit of 60/minute and a shared ceiling of 20,000/day. Conservative D1 reservations also stop the app at four million estimated row reads or 80,000 estimated row writes/day. These limits help preserve Cloudflare's finite allowance.

The usage panel is available only to Firebase user UIDs listed in `APP_ADMIN_UIDS`. Community ownership and moderator roles do not grant this deployment capability. Ordinary users do not receive detailed app-wide quota counters. The panel shows **GambCord's reservations**, not an exact Firebase Console billing total. Failed attempts can remain reserved, and operations you perform outside this backend are not included. Leave headroom and use the providers' dashboards to monitor actual usage.

The first safety limit reached wins. For example, the D1 reservation budget can stop the app before it reaches 20,000 API requests. Those reservations include headroom for multiple database operations per request; they are deliberately conservative.

### What happens when Firestore runs out

1. Every accepted message has already been committed to D1, along with the channel revision.
2. If the Firestore budget is exhausted, its API returns a quota error, or it is temporarily unavailable, the Worker serves messages from D1.
3. New messages continue to be stored in D1 while that database and the Worker remain available.
4. A Firestore snapshot is used again only when its revision matches D1. A stale snapshot cannot overwrite the current conversation view.

This is a working fallback for Firestore. It is not an unlimited additional free allowance, a second Firebase account, or a full disaster-recovery system. D1 stores the complete authoritative history and is required even during normal operation. Export it periodically if the conversations matter to you.

### What the fallback does not cover

| Limit or outage | Effect |
| --- | --- |
| Firebase Authentication/email limit | New sign-ups, verification emails, resets, or sign-in can be affected; changing the message store does not fix authentication. |
| Firestore daily quota or unavailable API | D1 serves messages, subject to its own availability. |
| Worker app-wide request budget | Requests stop until the configured daily budget resets. |
| Cloudflare Worker or D1 provider limit/outage | The API cannot continue serving chat. Already loaded messages remain visible in the current tab, but new sends cannot be acknowledged. |
| Database/storage capacity | Additional data may be refused; monitor usage and export/manage history. |

Cloudflare Workers Free currently allows 100,000 requests/day. D1 Free currently allows five million rows read/day and 100,000 rows written/day, with 500 MB per database and 5 GB total account storage. These are provider quotas, not message counts: one app operation can touch several rows, indexes, and counters. Worker/D1 daily limits reset at midnight UTC. D1 free daily limits are enforced and can stop queries when reached. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [D1 quota enforcement](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/)

This free configuration is intended for a small community. At a ten-second active polling interval, each continuously active window makes about 360 polls/hour before other actions; idle and hidden-tab handling reduce that. Many permanently open active tabs can consume the shared request budget even when message traffic is low.

The app also defaults to a total storage ceiling of 50,000 message records (`MAX_MESSAGES`). Deleted-message placeholders can still occupy records; the chat delete control is not a bulk database retention tool. Hidden reaction records on deleted messages are retained and still count toward the app-wide 100,000-reaction ceiling. Export and plan history cleanup or a larger deployment before reaching that capacity.

### Adjusting limits or trying backup mode

Worker limits live in `backend/wrangler.toml`. Frontend polling intervals live in `web/config.js`. For local deployment, run `npx wrangler deploy` from `backend` after changing backend configuration. For the GitHub Actions route, commit the change and run **Deploy GambCord backend**. For branch-based Pages publishing, replace the published `config.js` and wait for Pages to update. For the full-project Actions route, keep the file at `web/config.js`, commit it, and manually run **Deploy GambCord website**; these workflows do not run automatically on commits.

To test D1 operation deliberately, set `FIRESTORE_ENABLED = "false"`, deploy, and send a message from the two test accounts. Restore it to `"true"` and deploy when finished. This disables only the Firestore message snapshot; Firebase Authentication is still used.

Configuration values are clamped to the code's built-in ceilings. Raising app budgets within those ceilings does not raise Firebase or Cloudflare's provider allowances. Staying on Spark and Workers Free avoids usage-based billing for these services, but it also means reaching a provider limit can interrupt service. Do not enable a paid plan expecting these app counters to be a provider billing cap.

## Alternative: deploy from GitHub Actions

This route runs the deployment tool on GitHub's Linux runner. You can manage the setup through your browser and use it even when your computer cannot run the current Wrangler release. Complete the Firebase project, Authentication, Firestore rules, and service-account steps above first.

### A. Create the Cloudflare resources in its dashboard

1. Sign into Cloudflare and stay on **Workers Free**.
2. Open **Storage & Databases → D1** (the dashboard grouping can vary), create a database named **`gambcord`**, and copy its database ID.
3. Open **Workers & Pages**, create a simple **Hello World** Worker, and name it **`gambcord-api`**. If asked, select your `workers.dev` subdomain. The supplied workflow will replace this placeholder with the app backend.
4. Copy that Worker's HTTPS URL and your Cloudflare **Account ID** from the dashboard.

Creating the placeholder Worker first lets the deployment token have permission to update that particular Worker. A token with only the current **Editor** role cannot create a new Worker; creation needs a broader Workers **Admin** role. [Workers roles and permissions](https://developers.cloudflare.com/workers/authorization/workers/)

### B. Configure and upload the full project

1. Edit `backend/wrangler.toml` using step 7: use the D1 database ID, Firebase project ID, and the GitHub Pages origin. Keep the Worker name exactly the same as the placeholder you created.
2. Edit `web/config.js` using step 9 and the copied Worker URL.
3. Create a public GitHub repository named `gambcord`.
4. Upload the **entire extracted project's contents**, including `web/`, `backend/`, `scripts/`, and **`.github/workflows/`**, to the repository root. The root should contain those folders, not another wrapper folder named `gambcord`.
5. Make sure both `.github/workflows/deploy-backend.yml` and `.github/workflows/deploy-pages.yml` appear in GitHub. If the browser file picker skipped the hidden `.github` folder, use GitHub's **Add file → Create new file**, enter each complete workflow path, and copy the corresponding supplied file's text.
6. Keep the service-account JSON and local secret files out of the repository. They are added as encrypted repository secrets in the next step.

The full-project route keeps `index.html` inside `web/`; the supplied Pages workflow publishes that folder. Do not combine it with the root-only branch publishing instructions in step 10.

### C. Create the deployment token and repository secrets

In Cloudflare, open **API Tokens** and create a token scoped only to the account containing this app. Grant permission to update the `gambcord-api` Worker and to execute SQL against its D1 database. The current role system calls the Worker permission **Editor**; older token interfaces call it **Account → Workers Scripts → Edit**. Add **Account → D1 → Edit** and **Account → Account Settings → Read** when those entries are presented. The deployment must also be allowed to install the supplied SQLite Durable Object binding and migration. No DNS zone, R2, or KV permission is needed for this app. Restrict the Worker scope to your existing Worker when the interface offers it.

Then open the GitHub repository's **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret name | Secret value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare Account ID. |
| `CLOUDFLARE_API_TOKEN` | The deployment token you just created. |
| `FIREBASE_SERVICE_ACCOUNT` | The complete contents of the downloaded Google service-account JSON file. |

Enter these in the **Secrets** interface, not in a source file, issue, workflow YAML, or ordinary repository variable. The workflow passes the private Firebase credential to the Worker secret; the frontend never receives it. [Cloudflare's GitHub Actions guide](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)

### D. Run the deployments

1. In the repository's **Actions** tab, enable workflows if GitHub asks.
2. Select **Deploy GambCord backend** (supplied by `deploy-backend.yml`) and choose **Run workflow** on `main`.
3. Wait for that run to finish successfully. It installs the pinned deployment tool, applies the supplied D1 schema, deploys the Worker, and installs the private Worker secret.
4. Open the Worker URL followed by `/health`. It should now return the app's health JSON.
5. In **Settings → Pages**, set **Source** to **GitHub Actions**.
6. Open **Actions**, select **Deploy GambCord website** (supplied by `deploy-pages.yml`), and run it on `main`.
7. Wait for the Pages deployment to finish, then open the published website address shown by GitHub.
8. Complete the two-account test in step 11.

If a workflow fails, open its failed step to read the error. Missing secrets, a mismatched D1 ID, missing token permission, or unedited placeholders must be corrected before rerunning. Do not paste secret values into workflow logs when troubleshooting.

For later changes, update the corresponding source files and run the appropriate deployment workflow again. Only people you trust to deploy the backend should have permission to change its workflow or run code with these repository secrets.

## Maintenance

### Make a private D1 export

From `backend`, run:

```text
npx wrangler d1 export DB --remote --output=../../gambcord-backup.sql
```

Keep that export private: it contains chat content and account/profile identifiers. Store it outside the website repository. The application's Firestore fallback does not replace an independent backup of D1.

### Update the app

For this release, follow [UPDATE-5.3.md](UPDATE-5.3.md) and deploy the updated **backend and website**. The update ZIP preserves your configuration by omitting `web/config.js` and `backend/wrangler.toml`; add `APP_ADMIN_UIDS` to your existing Worker configuration if you want usage-dashboard access. If you use the full ZIP for an upgrade, copy your configured versions of those two files into it before deploying. Keep the existing Firebase project, D1 database, Worker name, Durable Object bindings, and Worker secrets.

For branch-based Pages publishing, replace the published files with the complete contents of `web/`. For the full-project Actions route, retain the `web/` directory, commit your changes, deploy **GambCord backend** first, then run **Deploy GambCord website**. The backend imports `web/emoji-data.js`; keep the full project layout available when building it. Publish all website files, including the new `emoji-data.js`, `emojis.js`, and `emojis.css`. Existing v5 installations need no new database or Durable Object migration for v5.3.

If you are upgrading from v1/v2/v3/v4, first follow the preservation and migration steps in [UPGRADE.md](UPGRADE.md), then apply [UPDATE-5.3.md](UPDATE-5.3.md). Retain the existing `v3-voice-rooms` migration and append the supplied `v5-minecraft-queue` migration if it is not already present. The v5.1 and v5.2 update guides remain available as historical references.

### Credential exposure

If a service-account key is accidentally committed or published, delete/revoke that key in Google Cloud IAM, create a replacement, and upload the new Worker secret. Removing the visible file alone does not revoke the old credential or remove it from Git history.

## Troubleshooting

For recovery, confirm `FIREBASE_WEB_API_KEY` matches the public config, `PUBLIC_APP_URL` includes the right repository path and allowed origin, Email link is enabled, and your hostname is authorized. A missing email can also mean the small provider allowance was used; the response deliberately does not reveal account existence. For uploads, check size/type, channel media permissions or Manage server permission, app storage, and shared daily upload/API budgets. For a queue setup error, deploy the complete v5 Worker with the `MINECRAFT_QUEUE` binding and migration. A queue with no other compatible waiting users will keep waiting until its 10-minute search expires.

| Symptom | What to check |
| --- | --- |
| The site shows setup/demo instead of sign-in | Ensure the published `config.js` has the real public Firebase values and HTTPS Worker URL. Hard-refresh after Pages finishes deploying. |
| Blank page when opening a local file | Use `START-PREVIEW.bat` or the Node preview command. `file://` is not the supported execution method. |
| GIF search only shows the starter gallery | In demo mode this is expected. For a live account, deploy the complete v5.3 Worker, preserve the correct `apiBaseUrl` and allowed origin, and keep `TENOR_SEARCH_ENABLED="true"`. Read the picker status: a search limit or unavailable Tenor page can also trigger fallback. Uploading GIF files remains available. |
| Sign-in reports an invalid API key | Copy the web-app config from the correct Firebase project. Do not use the service-account key here. |
| Sign-up is disabled or reports an operation error | Enable the Email/Password sign-in provider in Firebase Authentication. |
| Verification email does not arrive | Check the email spelling, spam folder, resend cooldown, Firebase email templates, and email sending limits. |
| The app still says the email is unverified | Use the verification refresh control or sign out and in again after completing the email link. |
| A chosen username is taken after verification | Choose another in the completion screen. Names are registered only after verification; no random replacement is assigned, and the same Firebase account is used for the retry. |
| No usage or quota controls are visible | This is expected for ordinary users, including community owners and moderators. For deployment-admin access, add the account’s exact Firebase User UID to `APP_ADMIN_UIDS`, deploy the backend, then sign out and in again. |
| Unauthorized domain error | Add the Pages hostname to Firebase authorized domains; use the hostname only. Add `localhost` separately when testing locally. |
| “Failed to fetch” or a CORS error | Check that the Worker is deployed, `apiBaseUrl` is correct, and `ALLOWED_ORIGINS` includes the exact website origin. Do not put the repository path into the origin. |
| Missing table/database error | Check the D1 binding `DB`, the correct database ID, and that `schema.sql` was executed with `--remote`. |
| Messages work but status remains in backup mode | Check `FIRESTORE_ENABLED`, project ID, default Firestore database, the service-account secret, its Datastore User IAM role, and actual Firestore quota. Backup mode may be an intentional budget decision. |
| Rate-limit message | Wait for the displayed retry period. Repeated retries do not create more capacity. |
| Invite does not work | Confirm the link is for this deployment and has not expired or reached its use limit. Create a fresh invitation if needed. |
| A direct-message handle is not found | The other user must have completed live sign-in/profile creation on this same backend. Enter their handle, not their display name or email. |
| Everyone sees request-budget errors | A deployment admin can check the app usage view and Cloudflare dashboards. Wait for the relevant reset or adjust usage; a Firebase fallback cannot bypass a Worker/D1 limit. |
| GitHub Pages returns 404 | Confirm `index.html` is at the configured publishing root, `main` is selected, and the Pages build has completed. |

## Official references

Compiled on **1 December 2026**; documentation and public limits checked **30 November–1 December 2026**. Providers can change console labels and free-tier policies; their current dashboards and documentation are authoritative.

- [Firebase web setup](https://firebase.google.com/docs/web/alt-setup)
- [Firebase email/password authentication](https://firebase.google.com/docs/auth/web/password-auth)
- [Firebase Authentication limits](https://firebase.google.com/docs/auth/limits)
- [Firebase Authentication troubleshooting](https://firebase.google.com/docs/auth/faq-and-troubleshooting)
- [Firestore quotas](https://firebase.google.com/docs/firestore/quotas)
- [Firestore REST API authentication](https://firebase.google.com/docs/firestore/use-rest-api)
- [Firestore IAM roles](https://firebase.google.com/docs/firestore/security/iam)
- [Cloudflare D1 getting started](https://developers.cloudflare.com/d1/get-started/)
- [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Wrangler installation and supported operating systems](https://developers.cloudflare.com/workers/wrangler/install-and-update/)
- [Cloudflare Worker roles and permissions](https://developers.cloudflare.com/workers/authorization/workers/)
- [Deploy Workers with GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [Cloudflare D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [D1 free daily quota enforcement](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/)
- [Cloudflare Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Cloudflare WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Cloudflare Realtime TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
- [Cloudflare Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/)
- [Browser screen-capture requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia)
- [GitHub Pages publishing configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

GambCord is an independent, Discord-inspired gaming community project. It is not affiliated with Discord, GitHub, Google, or Cloudflare.
