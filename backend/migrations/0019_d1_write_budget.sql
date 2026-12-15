-- Track write usage alongside reads so research ingestion can be shed before the Free-plan 100k/day ceiling.
ALTER TABLE d1_usage_totals ADD COLUMN rows_written INTEGER NOT NULL DEFAULT 0;
