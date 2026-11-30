"""Run with:  python -m jpsigma_mt5  (Windows, with the MetaTrader 5 terminal installed)."""
from __future__ import annotations

import logging
import sys

from .config import ConfigError, load_config
from .journal import Journal
from .server import make_server
from .terminal import BridgeError, Terminal


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    log = logging.getLogger("mt5-bridge")
    try:
        config = load_config()
    except ConfigError as exc:
        log.error("Configuration error: %s", exc)
        return 2
    try:
        import MetaTrader5 as mt5  # Windows only
    except ImportError:
        log.error("Install the MetaTrader5 package on Windows:  pip install -r requirements.txt")
        return 2
    terminal = Terminal(mt5, config, Journal(config.journal_path))
    try:
        terminal.connect()
        account = terminal.account()
    except BridgeError as exc:
        log.error("%s: %s", exc.code, exc.reason)
        return 1
    log.info("Connected: %s account on %s (%s)", "DEMO" if account["demo"] else "REAL",
             account["server"], account["currency"])
    if not account["demo"]:
        log.warning("Real account detected: charts and balances work, all order operations are LOCKED.")
    if not account["algoTradingEnabled"]:
        log.warning("Algo Trading is off in MetaTrader 5; orders will be refused until it is enabled.")
    server = make_server(terminal, config.host, config.port, config.secret)
    log.info("Listening on http://%s:%d (expose only through an HTTPS tunnel)", config.host, config.port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        terminal.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
