# GambCord v5 Minecraft queue

The Minecraft queue finds one random compatible player among people currently waiting on **your GambCord website**. It gives the pair a browser voice call and temporary text chat, with profile, friend, skip, block, and leave controls. It does not connect different GambCord deployments, launch Minecraft, create a Minecraft server, or verify a Minecraft account. Exchange game names and server/join details in chat, then join the game yourselves.

## 1. Deploy the queue backend

Follow [SETUP.md](SETUP.md) for a new installation or [UPGRADE.md](UPGRADE.md) for an existing one. Deploy the complete v5 Worker and schema before publishing the complete `web/` directory.

The supplied Worker configuration includes this additional binding and migration:

```toml
[[durable_objects.bindings]]
name = "MINECRAFT_QUEUE"
class_name = "GambCordMinecraftQueue"

[[migrations]]
tag = "v5-minecraft-queue"
new_sqlite_classes = ["GambCordMinecraftQueue"]
```

Keep the existing `VOICE_ROOMS` binding and `v3-voice-rooms` migration. In the existing `[vars]` section, keep `MINECRAFT_QUEUE_ENABLED="true"` and `VOICE_ENABLED="true"`. Preserve the same Worker URL, D1 database, Firebase project, origins, and secrets.

Cloudflare supports SQLite-backed Durable Objects on Workers Free. GambCord uses hibernating WebSockets for matchmaking and signaling. Free request, duration, and storage limits still apply across the account. [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

No new Firebase Storage bucket, Firestore collection, external matchmaking subscription, Minecraft plugin, or mod is required. Both players need verified GambCord accounts and access to this deployment. A separate Minecraft installation/server is used for the game itself.

## 2. Find a player

1. Sign in and choose **Minecraft queue** in the rail, sidebar, or Friends page.
2. Select **Java Edition**, **Bedrock Edition**, or **Either edition**.
3. Choose **Find a player**. If someone compatible is already waiting, the backend selects an eligible player at random. Otherwise, stay on the waiting screen until another player joins.
4. When matched, the card shows the other player's GambCord profile and opens a two-person voice session **muted**. Enable your microphone when ready and allow the browser permission. Incoming audio may require the visible **Enable audio** button.
5. Use the match's text chat to exchange your Minecraft name and server details. Edition preferences help pair people; they do not make Java and Bedrock servers automatically compatible.

The queue excludes yourself, blocked accounts in either direction, unavailable accounts, and up to three recent partners from the current queue session. A person can have only one active queue connection. Multiple tabs cannot create extra simultaneous matches for the same account.

There is no invented global online count. The backend's waiting count describes this queue at that point in time. If nobody compatible is waiting, the app waits; the local demo cannot produce a real match.

## 3. During a match

| Control | Result |
| --- | --- |
| View profile | Open the same compact, click-off profile used elsewhere. |
| Add friend | Send an ordinary GambCord friend request. The other person must accept; matching alone never adds a friend. |
| Skip & find next | End this pair's text and voice, stop local media, then start a new search subject to the five-second/daily limits. The old partner is told the match ended and can choose to search again. |
| Block player | Save the ordinary account block, end the current match, and exclude the blocked pair from future matches. Blocking also removes a friendship/request and applies existing direct-contact restrictions. |
| Leave voice | Stop the media call while keeping the current match's text chat available. |
| Leave queue | End the current match/search and its voice session. |

The call dock provides microphone, deafen, camera, and screen controls through the existing voice system. Camera and screen capture require their own explicit actions. A new match starts muted. Browsing another conversation keeps the queue reachable through navigation; signing out leaves it and stops capture.

## 4. Temporary text and access

Queue text is delivered to the active pair over its authenticated WebSocket. It is not saved as permanent D1/Firestore message history and no DM is created automatically. The client keeps a bounded live transcript and clears it when the match ends. Add each other as friends and use a normal DM if you want a continuing conversation/history. A recipient can still copy or capture messages; temporary storage is not a guarantee that another person cannot keep them.

The backend checks blocks/account status before matching, authorizing voice, and sending queue text. A match ID binds text and skip actions to their intended pair, so late commands cannot send text into a different match. Skip/block/leave invalidate the old voice room. If immediate invalidation fails, the UI closes its local call and server access is bounded by the existing lease expiry of at most 90 seconds.

Queue admission uses a verified Firebase token to obtain a single-use, 30-second WebSocket ticket. Firebase tokens are sent in authorization headers rather than WebSocket URLs. The brief one-use queue ticket is used for the socket handshake. Both queue and voice permissions renew every 45 seconds and expire within 90 seconds without renewal. Network loss, a sleeping device, or a closed tab can end a match; reconnect intentionally when ready.

## 5. Quota safeguards

| Queue limit | Default |
| --- | --- |
| Connected accounts | 64 at once, including waiting and matched users |
| Outstanding connection tickets | 32; each lasts 30 seconds and can be used once |
| Distinct participating accounts | 256 per UTC day |
| Matches across this deployment | 500 per UTC day |
| Opening a queue session | 3-second interval, 30 tickets/account/day |
| Search actions | 5-second interval, 30/account/day |
| Single search | Up to 10 minutes |
| Queue session | Up to 55 minutes, then join again |
| Match text | 500 characters/message; 2-second interval; 10/minute; 150/account/day; 3,000/app/day |
| Socket packets | Up to 4 KiB; 20/10 seconds and 60/minute per connection |

These are ceilings, not promised capacity. Admission/renewals and the D1 work needed for matching, voice authorization, and block checks share the existing app request and conservative D1 budgets. The first exhausted budget pauses the affected operation. A matched user has both queue and voice lease renewals: about 160 HTTP lease requests/hour, before other activity. Queue WebSocket work and Durable Object storage also consume their provider's allowances.

Audio/video travels through WebRTC, not Firestore documents. Queue text does not spend the Firestore recent-message snapshot budget. Firestore-to-D1 fallback still protects ordinary saved chat messages; it does not replace authentication, D1, the Worker, the queue, or voice signaling when those dependencies are unavailable.

## 6. Test with two or three accounts

1. Use two verified accounts on separate browsers or devices. Choose compatible editions and start searching. Check that each sees exactly the other person.
2. Send a text message each way. Enable microphones and confirm real audio. Use the [voice acceptance checklist](VOICE-SETUP.md#8-live-acceptance-checklist) for camera, screen capture, autoplay, and networks.
3. Choose **Add friend**; check that it creates a pending request and requires acceptance.
4. Skip. Check that old text disappears, the old media stops, and both users see the ended/new-search state correctly. Use a third account for the next match: recent-partner avoidance deliberately prevents immediate pairing with the person you just skipped.
5. Block a matched account. Verify the block appears under Friends → Blocked and that the pair does not match again. Unblocking does not restore friendship.
6. Close a tab or disconnect its network. Confirm the other side exits the match within the lease window. Sign out and check microphone/camera indicators are off.
7. Deny microphone access. Confirm text still works and no camera/screen is requested automatically. Try enabling the microphone later.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Queue is not configured | Deploy the v5 Worker with `MINECRAFT_QUEUE`, class `GambCordMinecraftQueue`, and the v5 migration. Upload all new frontend modules. |
| Waiting with no match | A second compatible, unblocked user must be actively waiting on the same deployment. Recent partners are excluded in the current session. |
| Already connected | Leave the queue in the other tab. If it disappeared unexpectedly, wait for its lease to expire. |
| Search ends after ten minutes | Start another search when ready; this bounds abandoned waiting sessions. |
| Text works but voice cannot connect | Check browser audio permissions, HTTPS/WSS, voice configuration, network access, and optional TURN. |
| Rate-limit message | Wait for its cooldown or the next UTC day; repeated joins/skips will not bypass it. |
| Queue unavailable while normal chat works | The queue/voice services have separate provider limits and dependencies. Check the Worker logs and Cloudflare usage. |

For an operational pause, set `MINECRAFT_QUEUE_ENABLED="false"` and redeploy. New entries are rejected; existing authorization stops on renewal or expires within its lease. Restore `"true"` to allow new sessions again.
