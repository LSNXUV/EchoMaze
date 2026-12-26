-- Echo Maze · Cloudflare D1 initial schema
-- Apply locally:  pnpm run db:migrate:local
-- Apply remotely: pnpm exec wrangler d1 migrations apply <your-d1-db-name> --remote

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS game_settings (
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  score_epoch INTEGER NOT NULL CHECK (score_epoch >= 1),
  media_revision INTEGER NOT NULL DEFAULT 1 CHECK (media_revision >= 1),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS run_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('tutorial', 'easy', 'normal', 'hard')),
  time_ms INTEGER NOT NULL CHECK (time_ms >= 1),
  echo_count INTEGER NOT NULL CHECK (echo_count >= 0),
  pickup_count INTEGER NOT NULL CHECK (pickup_count >= 0),
  spawned_items INTEGER NOT NULL CHECK (spawned_items >= 0),
  seed INTEGER NOT NULL CHECK (seed >= 0),
  rules_version INTEGER NOT NULL CHECK (rules_version >= 1),
  score INTEGER NOT NULL CHECK (score >= 0),
  config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
  score_epoch INTEGER NOT NULL CHECK (score_epoch >= 1),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_created ON run_records (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_runs_difficulty_created ON run_records (difficulty, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_runs_current ON run_records (rules_version, config_revision, score_epoch, id ASC);
CREATE INDEX IF NOT EXISTS idx_runs_epoch ON run_records (score_epoch, id ASC);
CREATE INDEX IF NOT EXISTS idx_runs_user ON run_records (user_id);
