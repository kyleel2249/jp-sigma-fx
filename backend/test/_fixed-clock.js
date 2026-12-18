// Pins Date to a fixed weekday inside the London session (Wed 2026-12-16 09:30 UTC).
//
// Several order-path tests exercise automated entries, which the server deliberately refuses while the FX market is
// closed or rolling over (Friday after 22:00 UTC through Sunday). Left on the real clock those tests pass Monday to
// Friday and fail every weekend and every Friday evening, which blocked CI and the Cloudflare deploy. Import this FIRST
// in a test file (before any module that reads the clock) so the whole file runs at a known, market-open time.
// Node runs each test file in its own process, so the pin never leaks into other files. Only Date is mocked.
import { mock } from 'node:test';

export const FIXED_NOW_MS = Date.parse('2026-12-16T09:30:00Z');
mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
