-- Otiva security hardening: one-time deal code attempts and moderation audit trail.
CREATE TABLE IF NOT EXISTS deal_confirmation_attempts (
  deal_id INTEGER NOT NULL,
  seller_telegram_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (deal_id, seller_telegram_id)
);
CREATE INDEX IF NOT EXISTS idx_deal_attempts_lock ON deal_confirmation_attempts(locked_until);
CREATE TABLE IF NOT EXISTS moderation_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL,
  admin_telegram_id TEXT NOT NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_moderation_audit_listing ON moderation_audit(listing_id, created_at);
CREATE INDEX IF NOT EXISTS idx_moderation_audit_admin ON moderation_audit(admin_telegram_id, created_at);
