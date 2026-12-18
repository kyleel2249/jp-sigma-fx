-- The owner identity is now the plain id "operator" (the backend's DEFAULT_USER_ID). Move every row saved under the former
-- Firebase-era owner id so ledger history, pair selections and approvals stay with the owner. OR IGNORE keeps a row that
-- would collide with an existing "operator" row instead of aborting the migration.
UPDATE OR IGNORE order_ledger SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE critic_audits SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE strategy_experiments SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE strategy_rejections SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE trade_lifecycle SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE live_strategy_approvals SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE critic_diagnostics SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE strategy_experiment_versions SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE critic_order_reviews SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE strategy_reinstatements SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE user_trading_pairs SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE user_forex_pair_selection SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE phone_heartbeats SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
UPDATE OR IGNORE desk_state SET uid = 'operator' WHERE uid = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
