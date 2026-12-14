-- Durable explanation for every scheduled strategy idea rejected by a server-side filter.
CREATE TABLE IF NOT EXISTS strategy_idea_audit (
  idea_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('demo', 'live')),
  symbol TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL DEFAULT '',
  classification TEXT NOT NULL CHECK (classification IN ('discarded', 'technical_failure', 'insufficient_evidence', 'genuine_failure', 'promising')),
  filter_code TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_strategy_idea_audit_created ON strategy_idea_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_strategy_idea_audit_symbol ON strategy_idea_audit(symbol, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_strategy_idea_audit_classification ON strategy_idea_audit(classification, created_at DESC);
