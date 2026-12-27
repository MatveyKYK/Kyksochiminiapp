CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  buyer_telegram_id TEXT NOT NULL,
  seller_telegram_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','confirmed','expired','cancelled')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  confirmed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_deals_buyer ON deals(buyer_telegram_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deals_seller ON deals(seller_telegram_id, created_at DESC);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  deal_id INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  author_telegram_id TEXT NOT NULL,
  target_telegram_id TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(deal_id, author_telegram_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_target ON reviews(target_telegram_id, created_at DESC);
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_telegram_id TEXT NOT NULL,
  blocked_telegram_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(blocker_telegram_id, blocked_telegram_id)
);
