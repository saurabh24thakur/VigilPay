CREATE TABLE IF NOT EXISTS transaction_event (
  id TEXT PRIMARY KEY,
  ts BIGINT NOT NULL,
  card_id TEXT NOT NULL,
  amount NUMERIC NOT NULL,
  currency TEXT NOT NULL,
  merchant TEXT NOT NULL,
  merchant_category TEXT NOT NULL,
  geo JSONB NOT NULL,
  device_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS risk_score (
  event_id TEXT PRIMARY KEY REFERENCES transaction_event(id) ON DELETE CASCADE,
  rule_scores JSONB NOT NULL,
  total_score INTEGER NOT NULL CHECK (total_score BETWEEN 0 AND 100),
  decision TEXT NOT NULL CHECK (decision IN ('clear', 'review', 'block'))
);

CREATE TABLE IF NOT EXISTS alert (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES transaction_event(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  reasons JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS transaction_event_card_ts_idx ON transaction_event(card_id, ts DESC);
CREATE INDEX IF NOT EXISTS alert_created_at_idx ON alert(created_at DESC);
