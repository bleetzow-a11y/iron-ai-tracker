PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, credentials TEXT NOT NULL, scopes TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_sync INTEGER, last_error TEXT NOT NULL DEFAULT '',
  reconnect INTEGER NOT NULL DEFAULT 0, sync_until INTEGER NOT NULL DEFAULT 0,
  history_cursor TEXT NOT NULL DEFAULT '', history_complete INTEGER NOT NULL DEFAULT 0,
  history_round INTEGER NOT NULL DEFAULT 0, history_due INTEGER NOT NULL DEFAULT 0,
  recent_cursor TEXT NOT NULL DEFAULT '', recent_since TEXT NOT NULL DEFAULT '', recent_round INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS runs (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id TEXT NOT NULL,
  start_time TEXT NOT NULL, civil_date TEXT NOT NULL, version TEXT NOT NULL,
  summary_json TEXT NOT NULL, detail_json TEXT, detail_status TEXT NOT NULL DEFAULT 'pending',
  detail_message TEXT NOT NULL DEFAULT '', retry_after INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL DEFAULT 0, history_seen INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(account_id,id)
);
CREATE INDEX IF NOT EXISTS runs_history ON runs(account_id,start_time DESC,id DESC);
CREATE TABLE IF NOT EXISTS run_exports (
  account_id TEXT NOT NULL, run_id TEXT NOT NULL, version TEXT NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(account_id,run_id,version,part),
  FOREIGN KEY(account_id,run_id) REFERENCES runs(account_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS oauth_states (
  hash TEXT PRIMARY KEY, browser_challenge TEXT NOT NULL, google_verifier TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tickets (
  hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  browser_challenge TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
);
