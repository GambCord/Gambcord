# GambCord 5.1 — profile pictures and Tenor GIFs

Version 5.1 fixes uploaded profile pictures that could remain stuck on initials and changes the composer’s GIF button into a Tenor starter gallery. All v5 gaming effects, crop controls, Minecraft queue, calls, social features, and quota safeguards remain.

## Update an existing v5 installation

1. Extract the new archive.
2. Preserve your real `web/config.js` values.
3. Replace your published website with the complete contents of the new `web/` directory. Include `gifs.js`, `gifs.css`, and `tenor-gifs.js`, along with the updated `app.js`, `styles.css`, and `index.html`.
4. Republish GitHub Pages, then hard-refresh the website.

**No database migration, backend deployment, new account, or API key is needed when updating from v5.0.** The backend remains version 5.0.0 and the existing media protocol is unchanged. If you use the full-project GitHub Actions route, commit the updated project and run **Deploy GambCord website**. For a new installation or an upgrade from v4/earlier, follow `SETUP.md` or `UPGRADE.md` for the existing v5 backend requirements.

## Use your profile picture as your avatar

Open **User settings → Edit profile → Upload profile picture**. Choose an image, position the crop, select **Use this crop**, then **Save profile**.

The saved picture appears in message avatars, the account area, friends/DMs/member lists, profile cards, and voice/queue views. Saving updates your current views without restarting a call. Gaming effects frame the picture; they do not replace it. Initials appear while a picture loads or when the image is unavailable.

The underlying fix watches the visible avatar container when deciding to load an uploaded picture. The previous loader watched a hidden, empty image, which could prevent the download from ever starting. The same fix improves server icon and banner loading.

## Pick a Tenor GIF

1. Click **GIF** beside a chat message box.
2. Browse the 12 starter GIFs, use **Gaming**, **Reactions**, or **Celebrate**, or search the selection.
3. Click a GIF to attach it. Add a caption if desired, then send the message.
4. **Upload a GIF** opens the existing GIF file picker. The separate image upload button also accepts GIF files.

The gallery includes Good game, Minecraft thumbs-up, Hello wave, BRB, laughing reactions, thanks, thinking, and celebrations. Shared messages link back to their source with **Via Tenor** attribution. Selecting a GIF prepares a draft; it does not immediately send it.

### Tenor service limitation

Google discontinued Tenor’s public API on **30 June 2026**, after closing new API registrations on **13 January 2026**. Tenor.com continues operating. This update therefore uses an explicitly labeled starter selection of public GIF links, not a live API integration. **Browse more on Tenor** opens Tenor’s website in a new tab, using your search terms. The in-app search filters the included selection only. [Official Tenor announcement](https://support.google.com/tenor/answer/10455265?hl=en)

To share a GIF found outside the starter gallery, use a GIF file you have saved and choose **Upload a GIF**. The app does not read your Tenor account, scrape its search pages, request an API key, or automatically import a choice from the other tab.

## Storage and limits

Gallery search runs locally and does not call Firebase or the GambCord backend. The selected GIF loads from Tenor’s public media host. Sending one uses the same ordinary message limits and media permissions as other attachments; it does not consume GambCord’s image-upload storage. Browsing previews still uses your device’s network connection.

Uploaded GIF files continue to use the existing 1 MiB/file limit and shared upload/storage budgets. Blocking, channel permissions, timeouts, the two-second message cooldown, and Firestore-to-D1 message fallback are unchanged.

## Validation

**333 automated tests pass**: 266 core/backend/client tests plus 67 DOM/event workflow tests. New checks cover visible-container image loading, fallback initials, current pictures in active calls/queues, existing-message updates, GIF search/filtering, source attribution, draft preservation, stale account/channel selection, pending-upload replacement, and safe external search URLs. Browser layout painting and deployed third-party image delivery still depend on the user’s browser/network. See `TEST-REPORT.md` for the complete verification scope.
