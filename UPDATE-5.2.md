# GambCord 5.2 — automatic Tenor GIF search

Clicking **GIF** now loads gaming GIFs from Tenor automatically. Type a subject to find matching GIFs, select one, add an optional caption, and send it. The picker no longer limits a configured live account to the original 12 starter GIFs.

The v5.1 profile-picture fix and all existing gaming effects, crop controls, Minecraft queue, calls, social features, and quota safeguards are included.

## Update an existing v5 or v5.1 installation

This update needs **both the Worker and the website**. Keep your existing Firebase project, D1 database, Worker name/address, public configuration, and Worker secrets. No new account, Tenor key, database migration, or paid service is required for this update.

1. Extract the new archive into a fresh folder.
2. Copy your real values into the new `web/config.js` and `backend/wrangler.toml`. Preserve your Worker `name`, D1 database ID, Firebase settings, allowed origins, public app URL, existing Durable Object bindings/migration tags, and chosen budgets. Keep `TENOR_SEARCH_ENABLED = "true"` under the existing `[vars]` section.
3. Deploy the complete new backend, including `backend/src/tenor.js` and the updated `backend/src/index.js`.

From the new, configured `gambcord/backend` folder:

```text
npm install
npx wrangler login
npx wrangler deploy
```

The existing v5 database schema already contains the counters used by this feature. Do not create another database or replace the database ID.

4. Replace your published website with the complete contents of the new `web/` directory, preserving your real `config.js`. Include the updated `gifs.js`, `gifs.css`, `app.js`, and the supplied `tenor-gifs.js`; copying the whole directory avoids missing dependencies.
5. Republish GitHub Pages. Once it finishes, hard-refresh GambCord and sign in with a verified account.

For the full-project GitHub Actions route, commit the updated project and configuration, retain your repository secrets, then run **Deploy GambCord backend** followed by **Deploy GambCord website**. The backend workflow reapplies the existing additive schema; v5.2 does not introduce new tables or a new Durable Object migration.

If you are upgrading from v4 or earlier, follow [UPGRADE.md](UPGRADE.md) first. New installations use [SETUP.md](SETUP.md).

## Use automatic search

1. Open a text channel, DM, or group where you can send media.
2. Click **GIF**. The picker requests gaming GIFs automatically.
3. Type at least two characters to search, or choose a category. Results update after a short typing pause. Clear the search to return to the selected category’s default results; **All GIFs** and **Gaming** default to gaming.
4. Click a result to attach it. Your existing message text stays in the composer.
5. Add a caption if you want, then send the message normally.

The picker shows up to 24 GIFs per request. It does not automatically send a selection or add multiple attachments to one message. **Upload a GIF** still lets you send your own animated GIF file, subject to the existing 1 MiB upload limit. **Browse more on Tenor** opens Tenor’s website in another tab.

The local demo uses the included starter gallery and labels that behavior. Live discovery requires a configured, deployed v5.2 Worker and a signed-in account. If live search is unavailable, the picker labels its fallback instead of presenting the starter selection as fresh search results.

## How this connects to Tenor

Google stopped accepting new Tenor API integrations on **13 January 2026** and retired existing integrations on **30 June 2026**. Tenor.com continues operating. [Official Tenor announcement](https://support.google.com/tenor/answer/10455265?hl=en)

GambCord’s Worker reads GIF metadata from an ordinary public Tenor search page and returns a small, validated result list to the picker. This is an **unsupported public-page integration**, not the former official API. It needs no Tenor key, account cookie, or third-party application’s credentials. It does not execute upstream page scripts or forward upstream HTML into the app.

Tenor can change its markup or restrict access, which can stop automatic search. The Worker stops on blocked, redirected, malformed, oversized, or timed-out responses; it does not try to bypass those responses. The fallback gallery and GIF uploads remain available. Review [Tenor’s terms](https://tenor.com/legal-terms) before operating this integration; public accessibility is not a guarantee of provider support or permission.

## Quotas, caching, and privacy

| Control | Default |
| --- | --- |
| Typing delay | 550 milliseconds after the last edit |
| Search phrase | 2–80 characters; blank uses the selected category’s default |
| Results | At most 24 GIFs per request |
| Search calls per account | 8/minute and 100/UTC day |
| Search calls across the app | 2,000/UTC day |
| Actual Tenor page fetches | 500/app/UTC day |
| Fresh results cache | 15 minutes |
| Cached fallback lifetime | Up to 24 hours |
| Upstream response | At most 512 KiB and six seconds |
| Upstream failure cooldown | At least 60 seconds |

The browser reuses recent results in a bounded session cache. The Worker combines bounded memory caching, coalescing of simultaneous identical requests, and Cloudflare’s Cache API. Cloudflare cache entries are local to each data center; the shared D1 counters enforce application totals across instances. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

Search makes **no Firestore reads or writes**. Accepted backend calls still use the existing Worker/API and conservative D1 budgets; whichever limit is reached first pauses the action. Worker cache hits avoid another Tenor page fetch but still perform authentication and rate-limit accounting. Each accepted search reserves 100 D1 reads and 32 D1 writes as conservative safety allowances, not actual billing counts. Rate-limit checks and rejected calls still have provider overhead. Reaching a GIF-search limit does not grant an extra message allowance.

Search terms go from the Worker to Tenor without your Firebase token or GambCord account ID. GIF previews and sent GIFs load directly from `media.tenor.com`, so that host receives ordinary browser requests, including the viewer’s IP address. GambCord stores the chosen GIF URL with the message; it does not upload the GIF’s bytes into D1 or Firebase Storage. Sending remains subject to normal channel permissions, blocks, timeouts, and message limits.

Set `TENOR_SEARCH_ENABLED = "false"` in the existing `[vars]` section and redeploy the Worker to disable live discovery. The starter gallery, external Tenor link, and uploaded GIF files remain available.

To lower the app-wide allowances, change `TENOR_SEARCHES_PER_DAY = "2000"` and `TENOR_FETCHES_PER_DAY = "500"` in that same section, then redeploy. These settings can lower the defaults; they cannot raise the built-in ceilings. Per-account limits are fixed.

## Check the update

Use a real account on your deployed site for these checks:

1. Click **GIF** and confirm automatically loaded results appear.
2. Search for two different subjects, such as `minecraft` and `cats`; confirm the results change.
3. Type a caption, choose a result, and confirm the caption remains. Send it and check the GIF from a second account.
4. Close the picker during a search, reopen it, and confirm an older response does not overwrite the new view.
5. If the picker falls back, read its status. Confirm that the Worker is v5.2 and live search is enabled before attributing the problem to Tenor. Waiting for a limit reset, using the starter gallery, or uploading a GIF remain available options.

The supplied automated checks cover the new search route, validation, limits, cache/failure handling, and picker behavior. See [TEST-REPORT.md](TEST-REPORT.md) for the exact verification scope. Deployment-specific delivery from Tenor still depends on its availability and your network.
