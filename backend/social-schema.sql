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
