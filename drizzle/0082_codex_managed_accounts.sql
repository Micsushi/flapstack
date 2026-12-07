CREATE TABLE codex_managed_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
  current_revision TEXT,
  provider_identity TEXT,
  epoch INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE codex_managed_homes (
  revision TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES codex_managed_accounts(id),
  expected_epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending', 'ready', 'cleanup')),
  root_identity TEXT,
  home_identity TEXT,
  CHECK(state <> 'ready' OR (root_identity IS NOT NULL AND home_identity IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE codex_managed_selection (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  account_id TEXT NOT NULL REFERENCES codex_managed_accounts(id)
);
