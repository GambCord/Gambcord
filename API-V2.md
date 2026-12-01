# GambCord v2 API contract

For v4 additions and changed media/privacy behaviors, also read [API-V4.md](API-V4.md).

All `/v1` endpoints require a Firebase ID token for a verified email account. Public profiles never include email addresses. `GET /health` is public. Successful responses use JSON; errors use `{error:{code,message,retryAfter?}}`.

## Profiles and friends

Profiles contain `id`, `handle`, `displayName`, `color`, `bio`, `avatarUrl`, `bannerUrl`, `effect`, and `createdAt`. Effects are `none`, `glow`, `sparkle`, or `orbit`.

| Method and route | Request | Response |
| --- | --- | --- |
| `POST /v1/profile` | Profile fields to update; omitted customization fields are preserved | `{user:profile}` |
| `GET /v1/profiles/:uid` | — | `{profile,relationship}` |
| `GET /v1/friends` | — | `{friends:[profile],incoming:[profile],outgoing:[profile]}` |
| `POST /v1/friends` | `{handle}` | `{profile,relationship}` |
| `POST /v1/friends/:uid` | `{action:'accept'|'decline'|'cancel'|'remove'}` | `{ok:true,relationship}` |

Relationships are `self`, `friends`, `incoming`, `outgoing`, or `none`. Direct messages can still be started with an exact handle without an existing friendship. Friends are capped at 100 per person and pending requests at 50 incoming and 30 outgoing.

## Permissions and roles

Permission keys: `viewChannel`, `sendMessages`, `react`, `embedLinks`, `manageMessages`, `manageChannels`, `manageRoles`, `kickMembers`, `banMembers`, `timeoutMembers`, `manageServer`, `createInvites`.

A role is `{id,serverId,name,color,position,permissions,isEveryone}`. `permissions` is a map of permission keys to booleans. The `@everyone` role has position zero and initially allows viewing, sending, reactions, and embeds. Owners have all permissions. Other roles have positions 1–99. There are at most 20 roles per server and 10 assigned roles per member.

Role managers can only grant permissions they possess and manage roles below their own highest position. They cannot change their own roles or the owner's roles. Moderation cannot target yourself, the owner, or a member whose highest role is equal to or above yours. Owners bypass role comparisons when managing other members.

Channel overrides use `{roleId,allow:[keys],deny:[keys]}` and only support the first four permission keys. Apply the everyone override first, then aggregate other matching roles' denies and allows. Owners bypass overrides. A denied `viewChannel` prevents channel reads and actions. Non-owner channel managers cannot change equal/higher-role overrides or grant unowned capabilities, including by removing denies; unchanged protected entries may remain in the replacement payload.

| Method and route | Request / response |
| --- | --- |
| `GET /v1/servers/:sid` | `{server,channels,members,roles,myPermissions}` |
| `PATCH /v1/servers/:sid` | `{name?,icon?,color?,bannerUrl?}` → `{server}` |
| `POST /v1/servers/:sid/roles` | `{name,color,position,permissions}` → `{role}` |
| `PATCH /v1/servers/:sid/roles/:rid` | Role fields → `{role}` |
| `DELETE /v1/servers/:sid/roles/:rid` | Deletes a non-everyone role |
| `PUT /v1/servers/:sid/members/:uid/roles` | `{roleIds}` → `{member}` |
| `GET /v1/channels/:cid/permissions` | `{overrides}` |
| `PUT /v1/channels/:cid/permissions` | `{overrides}` → `{overrides,channel}` |

Servers include `bannerUrl` and `memberCount`. Server members extend profiles with `roleIds`, `highestRolePosition`, and `timeoutUntil`. Returned channels include effective `permissions`; inaccessible channels are omitted from lists.

## Moderation

`POST /v1/servers/:sid/members/:uid/moderate` accepts `{action:'kick'|'ban'|'timeout'|'untimeout',durationMinutes?,reason?}` and returns `{ok:true}`. Timeouts last at most 28 days, expire automatically, and block server mutations while allowing reads. They do not affect direct messages or other servers. Bans prevent rejoining; kicks remove current membership. The active ban list is capped at 100 per server; a refused ban does not kick its target.

`GET /v1/servers/:sid/bans` returns `{bans:[{user:profile,reason,createdAt,byId}]}`. `DELETE /v1/servers/:sid/bans/:uid` removes a ban.

## Media and reactions

Messages retain the v1 fields and add `media` (descriptor or null), `reactions:[{emoji,count,me}]`, and an enhanced author profile. `GET /v1/channels/:cid/messages` also returns current channel `permissions`.

`POST /v1/channels/:cid/messages` accepts `{id:uuidV4,body,media?:{kind:'gif'|'video'|'image',url}}`. Text can be empty when media is provided. Structured media requires `embedLinks`. A returned descriptor has `kind:'gif'|'video'|'image'|'youtube'|'vimeo'`, `url`, and optional `embedUrl`. Only validated HTTPS links and reconstructed, allowlisted video player URLs are accepted. There is no arbitrary embed HTML, media upload endpoint, or paid GIF search integration.

`POST /v1/channels/:cid/messages/:mid/reactions` accepts `{emoji,active:boolean}` and returns `{reactions,status}`. It sets a desired state rather than toggling, making retries safe. Reactions use a bounded standard emoji palette with at most 8 types per message, and share message-action pacing.

## Quota and compatibility

D1 holds canonical messages, profiles, membership, permissions, and moderation state. Firestore holds compact generic message snapshots. Personalized reactions, media metadata, and current author profiles are added from D1 after authorization; personalized `me` flags must never enter shared snapshots.

The v2 schema is additive and rerunnable. Existing v1 database IDs, Worker names/URLs, Firebase project, credentials, and Firestore collection identity must be retained when upgrading. The new branding does not require migrating accounts or message history to another provider project.
