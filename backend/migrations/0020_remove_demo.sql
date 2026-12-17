-- Demo trading has been removed. Drop the simulated-exchange journal and its indexes.
DROP INDEX IF EXISTS idx_demo_orders_uid_status;
DROP INDEX IF EXISTS idx_demo_orders_symbol_status;
DROP INDEX IF EXISTS idx_demo_orders_created;
DROP TABLE IF EXISTS demo_orders;
