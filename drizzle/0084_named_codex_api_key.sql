ALTER TABLE codex_managed_accounts
  ADD COLUMN auth_mode TEXT NOT NULL DEFAULT 'subscription' CHECK(auth_mode IN ('subscription', 'api-key'));
--> statement-breakpoint
ALTER TABLE codex_managed_homes
  ADD COLUMN api_key_file_identity TEXT;
