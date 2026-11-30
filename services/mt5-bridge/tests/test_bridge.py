import json
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fake_mt5 import NOW, OFFSET, Clock, FakeMT5  # noqa: E402
from jpsigma_mt5.config import Config, ConfigError, load_env_file  # noqa: E402
from jpsigma_mt5.journal import Journal  # noqa: E402
from jpsigma_mt5.server import make_server, sign  # noqa: E402
from jpsigma_mt5.terminal import BridgeError, Terminal, comment_for  # noqa: E402

SECRET = "s" * 40
ORDER = {"clientOrderId": "order-00000001", "symbol": "EURUSD", "side": "BUY", "volume": 0.1,
         "stopLoss": 1.0980, "takeProfit": 1.1040}


class Base(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.mt5 = FakeMT5(self.clock)
        self.tmp = tempfile.TemporaryDirectory()
        self.path = str(Path(self.tmp.name) / "j.sqlite3")
        self.journal = Journal(self.path)
        self.t = Terminal(self.mt5, Config(secret=SECRET), self.journal, self.clock, self.clock.sleep)

    def tearDown(self):
        self.journal.close()
        self.tmp.cleanup()

    def code(self, fn, *args):
        with self.assertRaises(BridgeError) as ctx:
            fn(*args)
        return ctx.exception.code


class ConfigTests(unittest.TestCase):
    def test_requires_long_secret_and_complete_login(self):
        with self.assertRaises(ConfigError):
            Config.from_env({"MT5_BRIDGE_SECRET": "short"})
        with self.assertRaises(ConfigError):
            Config.from_env({"MT5_BRIDGE_SECRET": SECRET, "MT5_LOGIN": "5"})
        with self.assertRaises(ConfigError):
            Config.from_env({"MT5_BRIDGE_SECRET": SECRET, "MT5_MAX_RISK_PCT": "50"})
        c = Config.from_env({"MT5_BRIDGE_SECRET": SECRET, "MT5_ALLOWED_SYMBOLS": "EURUSD, XAUUSD.m"})
        self.assertEqual(c.host, "127.0.0.1")
        self.assertEqual(c.allowed_symbols, {"EURUSD", "XAUUSD.m"})

    def test_env_file_does_not_override_real_environment(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / ".env"
            f.write_text('# c\nA="1"\nB=2\n', encoding="utf-8")
            env = {"B": "real"}
            load_env_file(f, env)
        self.assertEqual(env, {"A": "1", "B": "real"})


class MarketDataTests(Base):
    def test_candles_are_converted_to_utc(self):
        r = self.t.candles("EURUSD", "1m", 3)
        self.assertTrue(r["timeCalibrated"])
        self.assertEqual(r["candles"][-1]["time"], int(NOW // 60 * 60) * 1000)
        self.assertLess(abs(r["tickAgeMs"]), 1000)

    def test_frozen_market_is_never_reported_fresh(self):
        self.mt5.ticking, self.mt5.tick_lag = False, 3600
        r = self.t.candles("EURUSD", "1m", 3)
        self.assertFalse(r["timeCalibrated"])
        self.assertIsNone(r["tickAgeMs"])
        self.assertEqual(self.code(self.t.place, ORDER), "STALE_MARKET_DATA")
        self.assertEqual(self.mt5.sent, [])

    def test_configured_offset_marks_old_tick_stale(self):
        self.t = Terminal(self.mt5, Config(secret=SECRET, server_utc_offset_minutes=OFFSET // 60),
                          self.journal, self.clock, self.clock.sleep)
        self.mt5.ticking, self.mt5.tick_lag = False, 600
        self.assertEqual(self.code(self.t.place, ORDER), "STALE_MARKET_DATA")

    def test_symbol_validation(self):
        self.assertEqual(self.code(self.t.candles, "../x", "1m"), "INVALID_SYMBOL")
        self.assertEqual(self.code(self.t.candles, "NOPE", "1m"), "UNKNOWN_SYMBOL")
        self.assertEqual(self.code(self.t.candles, "EURUSD", "2m"), "INVALID_INTERVAL")

    def test_disconnected_broker(self):
        self.mt5.terminal.connected = False
        self.assertEqual(self.code(self.t.account), "BROKER_DISCONNECTED")

    def test_stats_ignore_deposits_and_count_loss_streak(self):
        self.t.calibrate("EURUSD")
        def deal(ago, profit, kind=1, entry=1):
            at = NOW - ago + OFFSET
            return NS(type=kind, entry=entry, time=int(at), time_msc=int(at * 1000), profit=profit,
                      commission=-1.0, swap=0.0, fee=0.0, comment="")
        self.mt5.deals = [deal(10, -5), deal(20, -5), deal(30, 50), deal(40, 9999, kind=2)]
        self.assertEqual(self.t.stats(), {"todayRealized": 37.0, "consecutiveLosses": 2})


class OrderTests(Base):
    def test_places_protected_demo_order_once(self):
        first = self.t.place(ORDER)
        self.assertEqual(first["state"], "FILLED")
        again = self.t.place(ORDER)
        self.assertTrue(again["idempotent"])
        self.assertEqual(len(self.mt5.sent), 1)
        sent = self.mt5.sent[0]
        self.assertEqual((sent["sl"], sent["tp"], sent["price"]), (1.098, 1.104, 1.1001))
        self.assertEqual(sent["comment"], comment_for(ORDER["clientOrderId"]))
        self.assertLessEqual(len(sent["comment"]), 31)

    def test_reused_id_with_other_parameters(self):
        self.t.place(ORDER)
        self.assertEqual(self.code(self.t.place, {**ORDER, "volume": 0.2}), "CLIENT_ORDER_ID_REUSED")

    def test_real_account_is_locked_for_every_trade_operation(self):
        self.t.place(ORDER)
        self.mt5.account.trade_mode = FakeMT5.ACCOUNT_TRADE_MODE_REAL
        ticket = str(self.mt5.positions[0].ticket)
        self.assertEqual(self.code(self.t.place, {**ORDER, "clientOrderId": "order-00000002"}),
                         "REAL_ACCOUNT_LOCKED")
        self.assertEqual(self.code(self.t.close, {"ticket": ticket}), "REAL_ACCOUNT_LOCKED")
        self.assertEqual(self.code(self.t.modify, {"ticket": ticket, "stopLoss": 1.099}), "REAL_ACCOUNT_LOCKED")
        self.assertEqual(len(self.mt5.sent), 1)
        self.assertFalse(self.t.account()["demo"])

    def test_algo_trading_must_be_enabled(self):
        self.mt5.terminal.trade_allowed = False
        self.assertEqual(self.code(self.t.place, ORDER), "ALGO_TRADING_DISABLED")

    def test_limits(self):
        for change, expected in [
            ({"stopLoss": None}, "INVALID_REQUEST"),
            ({"stopLoss": 1.2}, "INVALID_STOP_SIDE"),
            ({"takeProfit": 1.0}, "INVALID_TAKE_PROFIT"),
            ({"stopLoss": 1.09995}, "STOPS_TOO_CLOSE"),
            ({"volume": 5.0}, "VOLUME_OUT_OF_RANGE"),
            ({"volume": 0.015}, "VOLUME_STEP"),
            ({"volume": 1.0}, "BRIDGE_RISK_LIMIT"),
            ({"volume": float("nan")}, "INVALID_REQUEST"),
            ({"clientOrderId": "x"}, "INVALID_REQUEST"),
        ]:
            with self.subTest(change=change):
                self.assertEqual(self.code(self.t.place, {**ORDER, **change}), expected)
        self.assertEqual(self.mt5.sent, [])

    def test_one_position_per_symbol(self):
        self.t.place(ORDER)
        self.assertEqual(self.code(self.t.place, {**ORDER, "clientOrderId": "order-00000002"}),
                         "POSITION_ALREADY_OPEN")

    def test_broker_rejection_is_final(self):
        self.mt5.send_result = "reject"
        self.assertEqual(self.t.place(ORDER)["state"], "REJECTED")
        self.assertEqual(self.t.place(ORDER)["state"], "REJECTED")
        self.assertEqual(len(self.mt5.sent), 1)

    def test_unknown_outcome_blocks_new_orders_and_is_never_resent(self):
        self.mt5.send_result = "none"
        self.assertEqual(self.t.place(ORDER)["state"], "UNKNOWN")
        self.assertEqual(self.t.place(ORDER)["state"], "UNKNOWN")
        self.assertEqual(len(self.mt5.sent), 1)
        self.assertEqual(self.code(self.t.place, {**ORDER, "clientOrderId": "order-00000002"}), "UNRESOLVED_ORDER")
        # survives a restart
        restarted = Terminal(self.mt5, Config(secret=SECRET), Journal(self.path), self.clock, self.clock.sleep)
        self.assertEqual(restarted.status(ORDER["clientOrderId"])["state"], "UNKNOWN")
        restarted.journal.close()

    def test_unknown_outcome_reconciles_from_broker(self):
        self.mt5.send_result = "none"
        self.t.place(ORDER)
        self.mt5.open_position(self.mt5.sent[0])
        self.assertEqual(self.t.status(ORDER["clientOrderId"])["state"], "FILLED")

    def test_manual_resolution_needs_confirmation(self):
        self.mt5.send_result = "none"
        self.t.place(ORDER)
        body = {"clientOrderId": ORDER["clientOrderId"]}
        self.assertEqual(self.code(self.t.resolve_not_executed, body), "CONFIRMATION_REQUIRED")
        done = self.t.resolve_not_executed({**body, "confirmation": "CONFIRMED NOT EXECUTED"})
        self.assertEqual(done["state"], "REJECTED")

    def test_position_without_stop_is_closed(self):
        self.mt5.drop_stop = True
        result = self.t.place(ORDER)
        self.assertIn("closed", result["warning"])
        self.assertEqual(self.mt5.positions, [])

    def test_modify_only_tightens_and_close_works(self):
        self.t.place(ORDER)
        ticket = str(self.mt5.positions[0].ticket)
        self.assertEqual(self.code(self.t.modify, {"ticket": ticket, "stopLoss": 1.0970}), "STOP_WIDENING_BLOCKED")
        self.assertEqual(self.t.modify({"ticket": ticket, "stopLoss": 1.0990})["state"], "FILLED")
        self.assertEqual(self.mt5.positions[0].sl, 1.099)
        self.assertEqual(self.t.modify({"ticket": ticket, "takeProfit": None})["state"], "FILLED")
        self.assertEqual(self.t.close({"ticket": ticket})["state"], "FILLED")
        self.assertEqual(self.code(self.t.close, {"ticket": ticket}), "POSITION_NOT_OPEN")

    def test_partial_close_is_not_reported_as_closed(self):
        self.t.place(ORDER)
        ticket = str(self.mt5.positions[0].ticket)
        self.mt5.order_send = lambda r: NS(retcode=10010, comment="Partial", order=1, deal=1, price=1.1, volume=0.05)
        self.assertEqual(self.t.close({"ticket": ticket})["state"], "PARTIAL")


class HttpTests(Base):
    def setUp(self):
        super().setUp()
        self.server = make_server(self.t, "127.0.0.1", 0, SECRET)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def call(self, target, method="GET", body=None, secret=SECRET, ts=None, nonce=None, tamper=None):
        raw = b"" if body is None else json.dumps(body).encode()
        ts = ts or str(int(time.time()))
        nonce = nonce or str(uuid.uuid4())
        headers = {"x-jps-timestamp": ts, "x-jps-nonce": nonce,
                   "x-jps-signature": sign(secret, method, target, ts, nonce, raw)}
        req = urllib.request.Request(self.base + target, data=(tamper or raw) or None, method=method, headers=headers)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(req, timeout=5) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_signed_requests(self):
        status, data = self.call("/account")
        self.assertEqual((status, data["demo"]), (200, True))
        self.assertNotIn("password", json.dumps(data).lower())
        status, data = self.call("/candles?symbol=EURUSD&interval=1m&limit=3")
        self.assertEqual((status, len(data["candles"])), (200, 3))
        status, data = self.call("/orders", "POST", ORDER)
        self.assertEqual((status, data["state"]), (200, "FILLED"))

    def test_rejects_bad_auth_replay_and_tampering(self):
        self.assertEqual(self.call("/account", secret="x" * 40)[0], 401)
        self.assertEqual(self.call("/account", ts=str(int(time.time()) - 120))[0], 401)
        nonce = str(uuid.uuid4())
        self.assertEqual(self.call("/account", nonce=nonce)[0], 200)
        self.assertEqual(self.call("/account", nonce=nonce)[0], 401)
        self.assertEqual(self.call("/orders", "POST", ORDER, tamper=json.dumps({**ORDER, "volume": 9}).encode())[0], 401)
        self.assertEqual(self.mt5.sent, [])

    def test_errors_are_structured(self):
        self.assertEqual(self.call("/nope")[1]["error"], "NOT_FOUND")
        self.assertEqual(self.call("/candles?symbol=EURUSD&limit=abc")[0], 400)


if __name__ == "__main__":
    unittest.main()
