CREATE TABLE rules (
  id INTEGER PRIMARY KEY,
  keywords TEXT NOT NULL,          -- comma separated
  dm_text TEXT NOT NULL,
  replies TEXT NOT NULL,           -- one public reply per line, picked at random
  media_id TEXT,                   -- NULL = every post
  enabled INTEGER NOT NULL DEFAULT 1,
  active_since INTEGER NOT NULL    -- polled comments older than this are ignored
);

-- One row per matching comment. status: dm -> reply -> done, or failed.
CREATE TABLE jobs (
  comment_id TEXT PRIMARY KEY,
  rule_id INTEGER NOT NULL,
  media_id TEXT NOT NULL,
  username TEXT NOT NULL,
  comment_text TEXT NOT NULL,
  comment_at INTEGER NOT NULL,
  source TEXT NOT NULL,            -- webhook or poll
  dm_text TEXT NOT NULL,
  reply_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'dm',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  dm_at INTEGER,                   -- last DM attempt, also used for the hourly cap
  reply_started INTEGER,           -- set before posting so a crash can never post twice
  error TEXT,
  created_at INTEGER NOT NULL
);

-- One DM per person, per rule, per post. A failed attempt does not count.
CREATE UNIQUE INDEX jobs_once ON jobs (rule_id, media_id, username) WHERE status <> 'failed';
CREATE INDEX jobs_open ON jobs (next_at) WHERE status IN ('dm', 'reply');
CREATE INDEX jobs_dm_at ON jobs (dm_at);
CREATE INDEX jobs_created ON jobs (created_at);

CREATE TABLE state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
