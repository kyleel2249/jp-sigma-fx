"""Runs the real bridge HTTP server over the fake terminal, for the Worker integration test."""
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import fake_mt5  # noqa: E402
from jpsigma_mt5.config import Config  # noqa: E402
from jpsigma_mt5.journal import Journal  # noqa: E402
from jpsigma_mt5.server import make_server  # noqa: E402
from jpsigma_mt5.terminal import Terminal  # noqa: E402

fake_mt5.NOW = time.time()
secret, mode = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "demo"
clock = fake_mt5.Clock()
clock.__class__.__call__ = lambda self: time.time()
mt5 = fake_mt5.FakeMT5(clock, trade_mode=2 if mode == "real" else 0)


def tick(name):
    now = time.time()
    return fake_mt5.NS(bid=mt5.bid, ask=mt5.ask, time=int(now + fake_mt5.OFFSET), time_msc=int((now + fake_mt5.OFFSET) * 1000))


mt5.symbol_info_tick = tick
if mode == "silent":  # order_send returns nothing: uncertain outcome
    mt5.send_result = "none"
journal = Journal(str(Path(tempfile.mkdtemp()) / "j.sqlite3"))
terminal = Terminal(mt5, Config(secret=secret, server_utc_offset_minutes=fake_mt5.OFFSET // 60), journal)
server = make_server(terminal, "127.0.0.1", 0, secret)
print(server.server_address[1], flush=True)
server.serve_forever()
