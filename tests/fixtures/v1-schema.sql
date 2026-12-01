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
