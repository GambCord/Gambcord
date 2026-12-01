PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 uid TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
 display_name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#f7a66a',
 disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)), created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS servers (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL, color TEXT NOT NULL,
 owner_id TEXT NOT NULL REFERENCES users(uid), created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS servers_owner ON servers(owner_id);
CREATE TABLE IF NOT EXISTS memberships (
 server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(uid), joined_at INTEGER NOT NULL,
 PRIMARY KEY(server_id,user_id)
);
CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id,server_id);
CREATE TABLE IF NOT EXISTS channels (
 id TEXT PRIMARY KEY, server_id TEXT REFERENCES servers(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('text','dm')), name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '', dm_key TEXT UNIQUE,
 revision INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS channels_server ON channels(server_id);
CREATE TABLE IF NOT EXISTS dm_members (
 channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(uid), PRIMARY KEY(channel_id,user_id)
);
CREATE INDEX IF NOT EXISTS dm_members_user ON dm_members(user_id,channel_id);
CREATE TABLE IF NOT EXISTS messages (
 id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 author_id TEXT NOT NULL REFERENCES users(uid), author_handle TEXT NOT NULL,
 author_name TEXT NOT NULL, author_color TEXT NOT NULL,
 body TEXT NOT NULL, created_at INTEGER NOT NULL, edited_at INTEGER,
 deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
);
CREATE INDEX IF NOT EXISTS messages_channel_history ON messages(channel_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS invites (
 server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
 code TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0,
 max_uses INTEGER NOT NULL DEFAULT 50
);
CREATE TABLE IF NOT EXISTS daily_usage (
 scope TEXT NOT NULL, period TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0,
 reads INTEGER NOT NULL DEFAULT 0, writes INTEGER NOT NULL DEFAULT 0,
 blocked_until INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(scope,period)
);
CREATE TABLE IF NOT EXISTS user_limits (
 uid TEXT PRIMARY KEY, api_window INTEGER NOT NULL DEFAULT 0, api_count INTEGER NOT NULL DEFAULT 0,
 send_window INTEGER NOT NULL DEFAULT 0, send_count INTEGER NOT NULL DEFAULT 0,
 send_day TEXT NOT NULL DEFAULT '', send_day_count INTEGER NOT NULL DEFAULT 0,
 last_send_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO app_state(key,value) VALUES('messages',0);

-- GambCord v2 is an additive upgrade. Re-running this file preserves v1 users,
-- memberships, messages, invites, limits, and existing Firestore snapshots.
CREATE TABLE IF NOT EXISTS server_settings (
 server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
 banner_url TEXT NOT NULL DEFAULT '', auth_revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS server_roles (
 id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
 name TEXT NOT NULL, color TEXT NOT NULL, position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 99),
 permissions INTEGER NOT NULL DEFAULT 0 CHECK(permissions BETWEEN 0 AND 4095),
 is_everyone INTEGER NOT NULL DEFAULT 0 CHECK(is_everyone IN (0,1)),
 UNIQUE(server_id,id), CHECK((is_everyone=1 AND position=0) OR (is_everyone=0 AND position>0))
);
CREATE INDEX IF NOT EXISTS roles_server ON server_roles(server_id,position);
CREATE UNIQUE INDEX IF NOT EXISTS roles_everyone ON server_roles(server_id) WHERE is_everyone=1;
CREATE TABLE IF NOT EXISTS member_roles (
 server_id TEXT NOT NULL, user_id TEXT NOT NULL, role_id TEXT NOT NULL,
 PRIMARY KEY(server_id,user_id,role_id),
 FOREIGN KEY(server_id,user_id) REFERENCES memberships(server_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(server_id,role_id) REFERENCES server_roles(server_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS member_roles_role ON member_roles(role_id,user_id);
CREATE INDEX IF NOT EXISTS member_roles_user ON member_roles(user_id,server_id,role_id);
CREATE TABLE IF NOT EXISTS channel_overrides (
 channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 role_id TEXT NOT NULL REFERENCES server_roles(id) ON DELETE CASCADE,
 allow_bits INTEGER NOT NULL DEFAULT 0 CHECK(allow_bits BETWEEN 0 AND 15),
 deny_bits INTEGER NOT NULL DEFAULT 0 CHECK(deny_bits BETWEEN 0 AND 15),
 PRIMARY KEY(channel_id,role_id), CHECK((allow_bits & deny_bits)=0)
);
CREATE INDEX IF NOT EXISTS channel_overrides_role ON channel_overrides(role_id,channel_id);
CREATE TABLE IF NOT EXISTS server_bans (
 server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(uid), by_id TEXT NOT NULL REFERENCES users(uid),
 reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
 PRIMARY KEY(server_id,user_id)
);
CREATE INDEX IF NOT EXISTS server_bans_recent ON server_bans(server_id,created_at DESC,user_id);
CREATE TABLE IF NOT EXISTS server_timeouts (
 server_id TEXT NOT NULL, user_id TEXT NOT NULL, by_id TEXT NOT NULL REFERENCES users(uid),
 reason TEXT NOT NULL DEFAULT '', until_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(server_id,user_id),
 FOREIGN KEY(server_id,user_id) REFERENCES memberships(server_id,user_id) ON DELETE CASCADE
);
-- Short-lived guards exist only inside a D1 batch transaction. Their first
-- INSERT checks the authorization revision; all following writes share that
-- decision, and the final DELETE removes it before the batch can commit.
CREATE TABLE IF NOT EXISTS mutation_guards (
 id TEXT PRIMARY KEY, server_id TEXT REFERENCES servers(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS message_media (
 message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 media_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS message_reactions (
 message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(uid), emoji TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(message_id,user_id,emoji)
);
CREATE INDEX IF NOT EXISTS message_reactions_user ON message_reactions(user_id,message_id);
-- Counts avoid rescanning every reacting member on each 30-message poll.
CREATE TABLE IF NOT EXISTS message_reaction_counts (
 message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 emoji TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0 CHECK(count>=0),
 PRIMARY KEY(message_id,emoji)
);
INSERT OR IGNORE INTO app_state(key,value) VALUES('reactions',(SELECT COUNT(*) FROM message_reactions));
CREATE TRIGGER IF NOT EXISTS reaction_added AFTER INSERT ON message_reactions BEGIN
 INSERT INTO message_reaction_counts(message_id,emoji,count) VALUES(NEW.message_id,NEW.emoji,1)
 ON CONFLICT(message_id,emoji) DO UPDATE SET count=count+1;
 UPDATE app_state SET value=value+1 WHERE key='reactions';
END;
CREATE TRIGGER IF NOT EXISTS reaction_removed AFTER DELETE ON message_reactions BEGIN
 UPDATE message_reaction_counts SET count=count-1 WHERE message_id=OLD.message_id AND emoji=OLD.emoji;
 DELETE FROM message_reaction_counts WHERE message_id=OLD.message_id AND emoji=OLD.emoji AND count=0;
 UPDATE app_state SET value=MAX(0,value-1) WHERE key='reactions';
END;
INSERT OR IGNORE INTO server_settings(server_id) SELECT id FROM servers;
INSERT OR IGNORE INTO server_roles(id,server_id,name,color,position,permissions,is_everyone)
 SELECT 'everyone_'||id,id,'@everyone','#9ea3b8',0,15,1 FROM servers;

-- Any membership or permission change invalidates in-flight authorization
-- decisions, including direct administrative changes made through the database.
CREATE TRIGGER IF NOT EXISTS server_created AFTER INSERT ON servers BEGIN
 INSERT OR IGNORE INTO server_settings(server_id) VALUES(NEW.id);
 INSERT OR IGNORE INTO server_roles(id,server_id,name,color,position,permissions,is_everyone)
 VALUES('everyone_'||NEW.id,NEW.id,'@everyone','#9ea3b8',0,15,1);
END;
CREATE TRIGGER IF NOT EXISTS server_changed AFTER UPDATE ON servers BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS channel_created AFTER INSERT ON channels WHEN NEW.server_id IS NOT NULL BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS channel_changed AFTER UPDATE OF name,description,server_id ON channels WHEN NEW.server_id IS NOT NULL BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS channel_removed BEFORE DELETE ON channels WHEN OLD.server_id IS NOT NULL BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=OLD.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_memberships_insert AFTER INSERT ON memberships BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_memberships_update AFTER UPDATE ON memberships BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_memberships_delete AFTER DELETE ON memberships BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=OLD.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_roles_insert AFTER INSERT ON server_roles BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_roles_update AFTER UPDATE ON server_roles BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_roles_delete AFTER DELETE ON server_roles BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=OLD.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_member_roles_insert AFTER INSERT ON member_roles BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_member_roles_update AFTER UPDATE ON member_roles BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_member_roles_delete AFTER DELETE ON member_roles BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=OLD.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_bans_insert AFTER INSERT ON server_bans BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_bans_update AFTER UPDATE ON server_bans BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_bans_delete AFTER DELETE ON server_bans BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=OLD.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_timeouts_insert AFTER INSERT ON server_timeouts BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_timeouts_update AFTER UPDATE ON server_timeouts BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_server_timeouts_delete AFTER DELETE ON server_timeouts BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=OLD.server_id;
END;
CREATE TRIGGER IF NOT EXISTS auth_channel_overrides_insert AFTER INSERT ON channel_overrides BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=(SELECT server_id FROM channels WHERE id=NEW.channel_id);
END;
CREATE TRIGGER IF NOT EXISTS auth_channel_overrides_update AFTER UPDATE ON channel_overrides BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=(SELECT server_id FROM channels WHERE id=NEW.channel_id);
END;
CREATE TRIGGER IF NOT EXISTS auth_channel_overrides_delete AFTER DELETE ON channel_overrides BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=(SELECT server_id FROM channels WHERE id=OLD.channel_id);
END;


-- GambCord v2 social/profile additions. Safe to apply to an existing v1 DB.
CREATE TABLE IF NOT EXISTS user_profiles (
  uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  bio TEXT NOT NULL DEFAULT '' CHECK(length(bio) <= 300),
  avatar_url TEXT NOT NULL DEFAULT '' CHECK(length(avatar_url) <= 2048),
  banner_url TEXT NOT NULL DEFAULT '' CHECK(length(banner_url) <= 2048),
  effect TEXT NOT NULL DEFAULT 'none' CHECK(effect IN ('none','glow','sparkle','orbit')),
  updated_at INTEGER NOT NULL
);

-- One row per unordered pair avoids conflicting opposite friend requests.
CREATE TABLE IF NOT EXISTS friendships (
  user_low TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  user_high TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','accepted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_low,user_high),
  CHECK(user_low < user_high),
  CHECK(requester_id IN (user_low,user_high))
);
CREATE INDEX IF NOT EXISTS friendships_low_status ON friendships(user_low,status);
CREATE INDEX IF NOT EXISTS friendships_high_status ON friendships(user_high,status);
CREATE INDEX IF NOT EXISTS friendships_requester_status ON friendships(requester_id,status);

-- GambCord v4 adds kinds without rebuilding the original channels table or
-- changing its foreign keys. channel_extras supplies the effective kind.
CREATE TABLE IF NOT EXISTS channel_extras (
 channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
 type TEXT NOT NULL CHECK(type IN ('voice','group')),
 owner_id TEXT REFERENCES users(uid), auth_revision INTEGER NOT NULL DEFAULT 0,
 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
 created_at INTEGER NOT NULL,
 CHECK((type='group' AND owner_id IS NOT NULL) OR (type='voice' AND owner_id IS NULL))
);
CREATE INDEX IF NOT EXISTS channel_extras_owner ON channel_extras(owner_id,type,archived);
CREATE TABLE IF NOT EXISTS group_member_order (
 channel_id TEXT NOT NULL,user_id TEXT NOT NULL,joined_at INTEGER NOT NULL,
 PRIMARY KEY(channel_id,user_id),
 FOREIGN KEY(channel_id,user_id) REFERENCES dm_members(channel_id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS user_blocks (
 blocker_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
 blocked_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
 created_at INTEGER NOT NULL, PRIMARY KEY(blocker_id,blocked_id),
 CHECK(blocker_id!=blocked_id)
);
CREATE INDEX IF NOT EXISTS user_blocks_blocked ON user_blocks(blocked_id,blocker_id);
CREATE TABLE IF NOT EXISTS user_privacy (
 uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
 revision INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS user_block_added AFTER INSERT ON user_blocks BEGIN
 INSERT INTO user_privacy(uid,revision) VALUES(NEW.blocker_id,1)
 ON CONFLICT(uid) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS user_block_removed AFTER DELETE ON user_blocks BEGIN
 INSERT INTO user_privacy(uid,revision) SELECT OLD.blocker_id,1 WHERE EXISTS(SELECT 1 FROM users WHERE uid=OLD.blocker_id)
 ON CONFLICT(uid) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS group_member_added AFTER INSERT ON dm_members BEGIN
 UPDATE channel_extras SET auth_revision=auth_revision+1 WHERE channel_id=NEW.channel_id AND type='group';
END;
CREATE TRIGGER IF NOT EXISTS group_member_removed AFTER DELETE ON dm_members BEGIN
 UPDATE channel_extras SET auth_revision=auth_revision+1 WHERE channel_id=OLD.channel_id AND type='group';
END;
CREATE TRIGGER IF NOT EXISTS channel_extras_added AFTER INSERT ON channel_extras WHEN NEW.type='voice' BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=(SELECT server_id FROM channels WHERE id=NEW.channel_id);
END;
CREATE TRIGGER IF NOT EXISTS group_owner_changed AFTER UPDATE OF owner_id ON channel_extras WHEN NEW.type='group' BEGIN
 UPDATE channel_extras SET auth_revision=auth_revision+1 WHERE channel_id=NEW.channel_id;
END;
CREATE TABLE IF NOT EXISTS server_voice_mutes (
 server_id TEXT NOT NULL,user_id TEXT NOT NULL,by_id TEXT NOT NULL REFERENCES users(uid),created_at INTEGER NOT NULL,
 PRIMARY KEY(server_id,user_id),
 FOREIGN KEY(server_id,user_id) REFERENCES memberships(server_id,user_id) ON DELETE CASCADE
);
-- Track mute-only revisions separately so voice can refresh a saved mute in
-- place while retaining the global authorization fence for message writes.
-- Existing databases retain their current global revision as the baseline;
-- only future mute changes contribute to this additive counter.
CREATE TABLE IF NOT EXISTS server_voice_revisions (
 server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL DEFAULT 0
);
-- Seed a zero baseline for existing servers, including a database that already
-- has active mute rows. A first post-upgrade unmute must have a counter to update.
INSERT OR IGNORE INTO server_voice_revisions(server_id,revision) SELECT id,0 FROM servers;
DROP TRIGGER IF EXISTS server_voice_mute_added;
CREATE TRIGGER server_voice_mute_added AFTER INSERT ON server_voice_mutes BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=NEW.server_id;
 INSERT INTO server_voice_revisions(server_id,revision) VALUES(NEW.server_id,1)
 ON CONFLICT(server_id) DO UPDATE SET revision=revision+1;
END;
DROP TRIGGER IF EXISTS server_voice_mute_removed;
CREATE TRIGGER server_voice_mute_removed AFTER DELETE ON server_voice_mutes BEGIN
 UPDATE server_settings SET auth_revision=auth_revision+1 WHERE server_id=OLD.server_id;
 UPDATE server_voice_revisions SET revision=revision+1 WHERE server_id=OLD.server_id;
END;


-- GambCord v4 protected image uploads and private account recovery metadata.
CREATE TABLE IF NOT EXISTS uploads (
 id TEXT PRIMARY KEY,
 channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 owner_id TEXT NOT NULL REFERENCES users(uid),
 message_id TEXT UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
 mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp','image/gif')),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 96),
 size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 1048576),
 width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 8192),
 height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 8192),
 data BLOB NOT NULL CHECK(length(data)=size_bytes),
 created_at INTEGER NOT NULL,
 CHECK(width*height<=20000000)
);
CREATE INDEX IF NOT EXISTS uploads_channel ON uploads(channel_id,owner_id);
CREATE INDEX IF NOT EXISTS uploads_pending ON uploads(created_at) WHERE message_id IS NULL;
INSERT OR IGNORE INTO app_state(key,value) VALUES('upload_bytes',0);
INSERT OR IGNORE INTO app_state(key,value) VALUES('upload_count',0);
CREATE TRIGGER IF NOT EXISTS uploads_capacity BEFORE INSERT ON uploads BEGIN
 SELECT CASE WHEN (SELECT value FROM app_state WHERE key='upload_bytes')+NEW.size_bytes>67108864
  OR (SELECT value FROM app_state WHERE key='upload_count')>=2000 THEN RAISE(ABORT,'upload_capacity') END;
END;
CREATE TRIGGER IF NOT EXISTS uploads_count_insert AFTER INSERT ON uploads BEGIN
 UPDATE app_state SET value=value+NEW.size_bytes WHERE key='upload_bytes';
 UPDATE app_state SET value=value+1 WHERE key='upload_count';
END;
CREATE TRIGGER IF NOT EXISTS uploads_count_delete AFTER DELETE ON uploads BEGIN
 UPDATE app_state SET value=MAX(0,value-OLD.size_bytes) WHERE key='upload_bytes';
 UPDATE app_state SET value=MAX(0,value-1) WHERE key='upload_count';
END;
CREATE TABLE IF NOT EXISTS account_recovery (
 uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
 email_hash TEXT NOT NULL UNIQUE,
 updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS recovery_limits (
 key TEXT PRIMARY KEY,
 hour INTEGER NOT NULL, hour_count INTEGER NOT NULL,
 day INTEGER NOT NULL, day_count INTEGER NOT NULL,
 last_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS recovery_limits_age ON recovery_limits(last_at);

-- v5 artwork and effect choices are additive: old profile CHECK constraints
-- remain untouched. Chat uploads and artwork share the same hard byte/count cap.
CREATE TABLE IF NOT EXISTS artwork (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
 server_id TEXT REFERENCES servers(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('profile-avatar','profile-banner','server-icon','server-banner')),
 mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 96),
 size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 1048576),
 width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 8192),
 height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 8192),
 data BLOB NOT NULL CHECK(length(data)=size_bytes),
 committed INTEGER NOT NULL DEFAULT 0 CHECK(committed IN (0,1)),
 created_at INTEGER NOT NULL,
 CHECK(width*height<=20000000),
 CHECK((kind IN ('profile-avatar','profile-banner') AND server_id IS NULL) OR (kind IN ('server-icon','server-banner') AND server_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS artwork_owner ON artwork(owner_id,server_id,kind);
CREATE INDEX IF NOT EXISTS artwork_server ON artwork(server_id,kind);
CREATE INDEX IF NOT EXISTS artwork_age ON artwork(created_at);
CREATE TABLE IF NOT EXISTS profile_artwork (
 uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
 avatar_id TEXT REFERENCES artwork(id) ON DELETE SET NULL,
 banner_id TEXT REFERENCES artwork(id) ON DELETE SET NULL,
 effect TEXT NOT NULL DEFAULT 'none' CHECK(effect IN ('none','glow','sparkle','orbit','ringworld','los_santos','vice_city','overworld','night_city','midnight_run','arcade')),
 updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS profile_artwork_avatar ON profile_artwork(avatar_id);
CREATE INDEX IF NOT EXISTS profile_artwork_banner ON profile_artwork(banner_id);
CREATE TABLE IF NOT EXISTS server_artwork (
 server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
 icon_id TEXT REFERENCES artwork(id) ON DELETE SET NULL,
 banner_id TEXT REFERENCES artwork(id) ON DELETE SET NULL,
 updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS server_artwork_icon ON server_artwork(icon_id);
CREATE INDEX IF NOT EXISTS server_artwork_banner ON server_artwork(banner_id);
CREATE TRIGGER IF NOT EXISTS artwork_capacity BEFORE INSERT ON artwork BEGIN
 SELECT CASE WHEN (SELECT value FROM app_state WHERE key='upload_bytes')+NEW.size_bytes>67108864
  OR (SELECT value FROM app_state WHERE key='upload_count')>=2000 THEN RAISE(ABORT,'upload_capacity') END;
END;
CREATE TRIGGER IF NOT EXISTS artwork_count_insert AFTER INSERT ON artwork BEGIN
 UPDATE app_state SET value=value+NEW.size_bytes WHERE key='upload_bytes';
 UPDATE app_state SET value=value+1 WHERE key='upload_count';
END;
CREATE TRIGGER IF NOT EXISTS artwork_count_delete AFTER DELETE ON artwork BEGIN
 UPDATE app_state SET value=MAX(0,value-OLD.size_bytes) WHERE key='upload_bytes';
 UPDATE app_state SET value=MAX(0,value-1) WHERE key='upload_count';
END;
