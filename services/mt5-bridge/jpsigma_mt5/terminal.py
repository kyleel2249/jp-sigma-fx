"""All MetaTrader 5 access. The official package is not thread-safe, so every call holds one lock.

Safety rules enforced here, independently of the Worker:
* trading operations are refused unless the connected account is a broker DEMO account;
* every new order needs a stop-loss, and is capped by volume, risk percent and open-position count;
* an order with an uncertain outcome is never re-sent.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import math
import re
import threading
import time

from .config import Config
from .journal import Journal

SYMBOL_RE = re.compile(r"^[A-Za-z0-9._#!&+\-]{1,32}$")
CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
TIMEFRAMES = {"1m": "TIMEFRAME_M1", "5m": "TIMEFRAME_M5", "15m": "TIMEFRAME_M15",
              "1h": "TIMEFRAME_H1", "4h": "TIMEFRAME_H4"}
# Trade server return codes (MetaTrader 5 documentation).
DONE_CODES = {10008, 10009, 10010}      # placed, done, done partially
UNCERTAIN_CODES = {10011, 10012, 10028, 10031}  # processing error, timeout, locked, no connection
# symbol_info().filling_mode flags
FILLING_FLAG_FOK, FILLING_FLAG_IOC = 1, 2


class BridgeError(Exception):
    def __init__(self, code: str, reason: str, status: int = 422):
        super().__init__(reason)
        self.code, self.reason, self.status = code, reason, status


def comment_for(client_order_id: str) -> str:
    """Short, broker-safe order comment that identifies one client order (MT5 limits comments to 31 chars)."""
    return "jps" + hashlib.sha256(client_order_id.encode()).hexdigest()[:20]


def _positive(value, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise BridgeError("INVALID_REQUEST", f"{name} must be a number", 400)
    try:
        number = float(value)
    except ValueError as exc:
        raise BridgeError("INVALID_REQUEST", f"{name} must be a number", 400) from exc
    if not math.isfinite(number) or number <= 0:
        raise BridgeError("INVALID_REQUEST", f"{name} must be positive", 400)
    return number


class Terminal:
    def __init__(self, mt5, config: Config, journal: Journal, clock=time.time, sleep=time.sleep):
        self.mt5, self.config, self.journal = mt5, config, journal
        self._clock, self._sleep = clock, sleep
        self._lock = threading.RLock()
        self._trade_lock = threading.Lock()
        self._offset_s: int | None = (
            None if config.server_utc_offset_minutes is None else config.server_utc_offset_minutes * 60)
        self._last_tick_msc: dict[str, tuple[int, float]] = {}

    # ---- connection -------------------------------------------------------
    def connect(self) -> None:
        with self._lock:
            kwargs = {}
            if self.config.login is not None:
                kwargs = {"login": self.config.login, "password": self.config.password, "server": self.config.server}
            args = (self.config.terminal_path,) if self.config.terminal_path else ()
            if not self.mt5.initialize(*args, **kwargs):
                raise BridgeError("TERMINAL_UNAVAILABLE", f"MetaTrader 5 did not start: {self.mt5.last_error()}", 503)

    def shutdown(self) -> None:
        with self._lock:
            self.mt5.shutdown()

    def _ensure(self):
        """Returns (terminal_info, account_info), reconnecting once if the terminal dropped."""
        terminal, account = self.mt5.terminal_info(), self.mt5.account_info()
        if terminal is None or account is None:
            self.connect()
            terminal, account = self.mt5.terminal_info(), self.mt5.account_info()
        if terminal is None or account is None:
            raise BridgeError("TERMINAL_UNAVAILABLE", "MetaTrader 5 is not logged in", 503)
        if not terminal.connected:
            raise BridgeError("BROKER_DISCONNECTED", "The terminal is not connected to the broker server", 503)
        return terminal, account

    def _is_demo(self, account) -> bool:
        return account.trade_mode == self.mt5.ACCOUNT_TRADE_MODE_DEMO

    def _require_trading(self):
        terminal, account = self._ensure()
        if not self._is_demo(account):
            raise BridgeError("REAL_ACCOUNT_LOCKED",
                              "Order operations are only allowed on a broker demo account", 423)
        if not terminal.trade_allowed:
            raise BridgeError("ALGO_TRADING_DISABLED", "Enable the Algo Trading button in MetaTrader 5", 423)
        if not account.trade_allowed or not account.trade_expert:
            raise BridgeError("ACCOUNT_TRADING_DISABLED",
                              "The broker has disabled (automated) trading for this login", 423)
        return account

    @staticmethod
    def _account_key(account) -> str:
        return f"{account.login}@{account.server}"

    # ---- time -------------------------------------------------------------
    def _observe(self, symbol: str, tick) -> None:
        """MT5 timestamps are broker server time. A tick that has just changed is close to 'now',
        which reveals the server's UTC offset (always a multiple of 15 minutes)."""
        if self.config.server_utc_offset_minutes is not None or tick is None:
            return
        now, msc = self._clock(), int(tick.time_msc)
        previous = self._last_tick_msc.get(symbol)
        self._last_tick_msc[symbol] = (msc, now)
        if previous is None or msc <= previous[0] or now - previous[1] > 30:
            return
        raw = msc / 1000 - now
        offset = round(raw / 900) * 900
        if abs(raw - offset) <= 60 and abs(offset) <= 14 * 3600:
            self._offset_s = offset

    def calibrate(self, symbol: str, wait_s: float = 3.0) -> None:
        deadline = self._clock() + wait_s
        while True:
            with self._lock:
                self._observe(symbol, self.mt5.symbol_info_tick(symbol))
            if self._offset_s is not None or self._clock() >= deadline:
                return
            self._sleep(0.25)

    def _utc_ms(self, server_seconds: float) -> int:
        return int((server_seconds - (self._offset_s or 0)) * 1000)

    def _tick_age_ms(self, tick) -> int | None:
        if self._offset_s is None or tick is None:
            return None
        return int(self._clock() * 1000) - (int(tick.time_msc) - self._offset_s * 1000)

    # ---- symbols and market data -------------------------------------------
    def _symbol(self, symbol):
        if not isinstance(symbol, str) or not SYMBOL_RE.match(symbol):
            raise BridgeError("INVALID_SYMBOL", "Invalid symbol", 400)
        if not self.mt5.symbol_select(symbol, True):
            raise BridgeError("UNKNOWN_SYMBOL", f"The broker does not offer {symbol}", 404)
        info = self.mt5.symbol_info(symbol)
        if info is None:
            raise BridgeError("UNKNOWN_SYMBOL", f"The broker does not offer {symbol}", 404)
        return info

    def account(self) -> dict:
        with self._lock:
            terminal, a = self._ensure()
            return {
                "login": a.login, "server": a.server, "company": a.company, "currency": a.currency,
                "demo": self._is_demo(a), "balance": a.balance, "equity": a.equity,
                "profit": a.profit, "margin": a.margin, "marginFree": a.margin_free, "leverage": a.leverage,
                "terminalConnected": bool(terminal.connected), "algoTradingEnabled": bool(terminal.trade_allowed),
                "tradingAllowed": bool(a.trade_allowed and a.trade_expert),
                "serverUtcOffsetMinutes": None if self._offset_s is None else self._offset_s // 60,
                "limits": {"maxVolume": self.config.max_volume, "maxRiskPct": self.config.max_risk_pct,
                           "maxPositions": self.config.max_positions},
                "unresolvedOrders": self.journal.unresolved(self._account_key(a)),
            }

    def symbols(self, search: str = "", limit: int = 50) -> list[dict]:
        needle = (search or "").strip().lower()[:32]
        limit = max(1, min(int(limit), 200))
        with self._lock:
            self._ensure()
            items = self.mt5.symbols_get() or ()
            matched = [s for s in items if needle in s.name.lower() or needle in s.description.lower()]
            matched.sort(key=lambda s: (not s.visible, s.name))
            return [{"symbol": s.name, "description": s.description, "digits": s.digits,
                     "watched": bool(s.visible)} for s in matched[:limit]]

    def candles(self, symbol: str, interval: str, limit: int = 100) -> dict:
        if interval not in TIMEFRAMES:
            raise BridgeError("INVALID_INTERVAL", "Unsupported interval", 400)
        limit = max(1, min(int(limit), 1000))
        with self._lock:
            self._ensure()
            info = self._symbol(symbol)
        if self._offset_s is None:
            self.calibrate(symbol, 2.0)
        with self._lock:
            timeframe = getattr(self.mt5, TIMEFRAMES[interval])
            rates = self.mt5.copy_rates_from_pos(symbol, timeframe, 0, limit)
            if rates is None or len(rates) == 0:
                raise BridgeError("NO_CANDLES", f"No candle history yet: {self.mt5.last_error()}", 503)
            tick = self.mt5.symbol_info_tick(symbol)
            self._observe(symbol, tick)
            candles = [{"time": self._utc_ms(int(r["time"])), "open": float(r["open"]), "high": float(r["high"]),
                        "low": float(r["low"]), "close": float(r["close"]), "volume": float(r["tick_volume"])}
                       for r in rates]
            return {"symbol": symbol, "interval": interval, "digits": info.digits, "candles": candles,
                    "bid": tick.bid if tick else None, "ask": tick.ask if tick else None,
                    "tickAgeMs": self._tick_age_ms(tick),
                    # Until the offset is known candle times are shown in broker server time.
                    "timeCalibrated": self._offset_s is not None}

    # ---- positions and history ---------------------------------------------
    def _money_per_price_unit(self, info) -> float | None:
        """Account-currency value of a 1.0 price move for 1 lot."""
        if info.trade_tick_size > 0 and info.trade_tick_value > 0:
            return info.trade_tick_value / info.trade_tick_size
        return None

    def _position_dict(self, p) -> dict:
        info = self.mt5.symbol_info(p.symbol)
        per_unit = self._money_per_price_unit(info) if info else None
        return {
            "ticket": str(p.ticket), "symbol": p.symbol,
            "side": "BUY" if p.type == self.mt5.POSITION_TYPE_BUY else "SELL",
            "volume": p.volume, "openPrice": p.price_open, "currentPrice": p.price_current,
            "stopLoss": p.sl or None, "takeProfit": p.tp or None, "profit": p.profit,
            "openedAt": self._utc_ms(p.time), "fromBot": p.magic == self.config.magic,
            "digits": info.digits if info else 5,
            "notional": None if per_unit is None else abs(p.price_current * per_unit * p.volume),
        }

    def _positions(self) -> list:
        positions = self.mt5.positions_get()
        if positions is None:
            raise BridgeError("POSITIONS_UNAVAILABLE", f"Could not read positions: {self.mt5.last_error()}", 503)
        return list(positions)

    def positions(self) -> list[dict]:
        with self._lock:
            self._ensure()
            return [self._position_dict(p) for p in self._positions()]

    def stats(self) -> dict:
        """Today's (UTC) realised result and the current losing streak of closed deals."""
        with self._lock:
            self._ensure()
            now = self._clock()
            day_start = now - now % 86400
            offset = self._offset_s or 0
            # Query a padded window in server time, then filter precisely in UTC.
            start = dt.datetime.fromtimestamp(day_start - 2 * 86400, dt.timezone.utc)
            end = dt.datetime.fromtimestamp(now + 2 * 86400, dt.timezone.utc)
            deals = self.mt5.history_deals_get(start, end)
            if deals is None:
                raise BridgeError("HISTORY_UNAVAILABLE", f"Could not read history: {self.mt5.last_error()}", 503)
            trade_types = (self.mt5.DEAL_TYPE_BUY, self.mt5.DEAL_TYPE_SELL)
            today, closes = 0.0, []
            for d in deals:
                if d.type not in trade_types:
                    continue  # deposits, credits and corrections are not trading results
                at = d.time - offset
                net = d.profit + d.commission + d.swap + getattr(d, "fee", 0.0)
                if at >= day_start:
                    today += net
                if d.entry != self.mt5.DEAL_ENTRY_IN:
                    closes.append((d.time_msc, net, at))
            closes.sort(reverse=True)
            streak = 0
            for _, net, at in closes:
                if net >= 0 or now - at > 6 * 3600:
                    break
                streak += 1
            return {"todayRealized": round(today, 2), "consecutiveLosses": streak}

    # ---- orders -------------------------------------------------------------
    def preview(self, body: dict) -> dict:
        """Broker-side facts needed to size and risk-check an order. Never sends anything."""
        symbol, side = body.get("symbol"), body.get("side")
        if side not in ("BUY", "SELL"):
            raise BridgeError("INVALID_REQUEST", "side must be BUY or SELL", 400)
        stop = _positive(body.get("stopLoss"), "stopLoss")
        take = None if body.get("takeProfit") in (None, "") else _positive(body.get("takeProfit"), "takeProfit")
        with self._lock:
            self._ensure()
            self._symbol(symbol)
        if self._offset_s is None:
            self.calibrate(symbol)
        with self._lock:
            _, account = self._ensure()
            info = self._symbol(symbol)
            tick = self.mt5.symbol_info_tick(symbol)
            self._observe(symbol, tick)
            if tick is None or tick.bid <= 0 or tick.ask < tick.bid:
                raise BridgeError("INVALID_MARKET_DATA", "No valid bid/ask quote")
            price = tick.ask if side == "BUY" else tick.bid
            stop, take = round(stop, info.digits), None if take is None else round(take, info.digits)
            # A long is closed at the bid and a short at the ask.
            exit_ref = tick.bid if side == "BUY" else tick.ask
            if (side == "BUY" and stop >= exit_ref) or (side == "SELL" and stop <= exit_ref):
                raise BridgeError("INVALID_STOP_SIDE", "Stop loss is on the wrong side of the market", 400)
            if take is not None and ((side == "BUY" and take <= price) or (side == "SELL" and take >= price)):
                raise BridgeError("INVALID_TAKE_PROFIT", "Take profit is on the wrong side of the market", 400)
            minimum = info.trade_stops_level * info.point
            if abs(exit_ref - stop) < minimum or (take is not None and abs(take - exit_ref) < minimum):
                raise BridgeError("STOPS_TOO_CLOSE", f"The broker requires at least {minimum:g} distance for stops")
            order_type = self.mt5.ORDER_TYPE_BUY if side == "BUY" else self.mt5.ORDER_TYPE_SELL
            loss = self.mt5.order_calc_profit(order_type, symbol, 1.0, price, stop)
            margin = self.mt5.order_calc_margin(order_type, symbol, 1.0, price)
            per_unit = self._money_per_price_unit(info)
            if loss is None or loss >= 0 or margin is None or per_unit is None:
                raise BridgeError("PRICING_UNAVAILABLE", "The terminal could not value this order", 503)
            mid = (tick.bid + tick.ask) / 2
            return {
                "symbol": symbol, "side": side, "price": price, "stopLoss": stop, "takeProfit": take,
                "digits": info.digits, "lossPerLot": -loss, "marginPerLot": margin,
                "notionalPerLot": price * per_unit, "marginFree": account.margin_free,
                "spreadBps": (tick.ask - tick.bid) / mid * 10_000,
                "tickAgeMs": self._tick_age_ms(tick),
                "volumeMin": info.volume_min, "volumeStep": info.volume_step,
                "volumeMax": min(info.volume_max, self.config.max_volume),
                "netting": account.margin_mode != self.mt5.ACCOUNT_MARGIN_MODE_RETAIL_HEDGING,
            }

    def _filling(self, info) -> int:
        if info.filling_mode & FILLING_FLAG_FOK:
            return self.mt5.ORDER_FILLING_FOK
        if info.filling_mode & FILLING_FLAG_IOC:
            return self.mt5.ORDER_FILLING_IOC
        return self.mt5.ORDER_FILLING_RETURN

    def _check_and_send(self, request: dict):
        """Returns (state, details). State is FILLED, REJECTED or UNKNOWN."""
        # Stop/target changes go straight to the trade server, which validates them; order_check is for deals.
        if request["action"] == self.mt5.TRADE_ACTION_DEAL:
            check = self.mt5.order_check(request)
            if check is None:
                return "REJECTED", {"reason": f"order_check failed: {self.mt5.last_error()}"}
            if check.retcode not in (0, 10009):
                return "REJECTED", {"retcode": check.retcode, "reason": check.comment}
        try:
            result = self.mt5.order_send(request)
        except Exception as exc:  # outcome unknown: the request may have left the terminal
            return "UNKNOWN", {"reason": f"order_send raised {type(exc).__name__}"}
        if result is None:
            return "UNKNOWN", {"reason": f"No reply from order_send: {self.mt5.last_error()}"}
        details = {"retcode": result.retcode, "reason": result.comment, "order": str(result.order),
                   "deal": str(result.deal), "price": result.price, "volume": result.volume}
        if result.retcode in DONE_CODES:
            return "FILLED", details
        return ("UNKNOWN" if result.retcode in UNCERTAIN_CODES else "REJECTED"), details

    def place(self, body: dict) -> dict:
        client_id = body.get("clientOrderId")
        if not isinstance(client_id, str) or not CLIENT_ID_RE.match(client_id):
            raise BridgeError("INVALID_REQUEST", "clientOrderId must be 8-64 letters, digits, - or _", 400)
        volume = _positive(body.get("volume"), "volume")
        fingerprint = {"symbol": body.get("symbol"), "side": body.get("side"), "volume": volume,
                       "stopLoss": str(body.get("stopLoss")), "takeProfit": str(body.get("takeProfit"))}
        with self._trade_lock:
            existing = self.journal.get(client_id)
            if existing:
                if existing["request"] != fingerprint:
                    raise BridgeError("CLIENT_ORDER_ID_REUSED", "Use a new clientOrderId for a different order", 409)
                return {**self.status(client_id), "idempotent": True}
            with self._lock:
                account = self._require_trading()
                symbol = body.get("symbol")
                if self.config.allowed_symbols and symbol not in self.config.allowed_symbols:
                    raise BridgeError("SYMBOL_NOT_ALLOWED", "Symbol is not in MT5_ALLOWED_SYMBOLS", 403)
                key = self._account_key(account)
                pending = self.journal.unresolved(key)
                if pending:
                    raise BridgeError("UNRESOLVED_ORDER",
                                      f"Reconcile order {pending[0]} before sending new orders", 409)
            quote = self.preview(body)
            with self._lock:
                account = self._require_trading()
                if self._account_key(account) != key:
                    raise BridgeError("ACCOUNT_CHANGED", "The terminal switched accounts; retry", 409)
                age = quote["tickAgeMs"]
                if age is None or age > 45_000 or age < -5_000:
                    raise BridgeError("STALE_MARKET_DATA", "No fresh tick (market closed or time not calibrated)")
                info = self._symbol(symbol)
                if volume < info.volume_min - 1e-9 or volume > quote["volumeMax"] + 1e-9:
                    raise BridgeError("VOLUME_OUT_OF_RANGE",
                                      f"Volume must be between {info.volume_min:g} and {quote['volumeMax']:g} lots")
                steps = volume / info.volume_step
                if abs(steps - round(steps)) > 1e-6:
                    raise BridgeError("VOLUME_STEP", f"Volume must be a multiple of {info.volume_step:g}")
                if quote["lossPerLot"] * volume > account.equity * self.config.max_risk_pct / 100 + 1e-9:
                    raise BridgeError("BRIDGE_RISK_LIMIT", "Loss at stop exceeds MT5_MAX_RISK_PCT of equity")
                open_positions = self._positions()
                if len(open_positions) >= self.config.max_positions:
                    raise BridgeError("BRIDGE_POSITION_LIMIT", "MT5_MAX_POSITIONS reached")
                if any(p.symbol == symbol for p in open_positions):
                    raise BridgeError("POSITION_ALREADY_OPEN", f"A position is already open on {symbol}", 409)
                if quote["marginPerLot"] * volume > account.margin_free:
                    raise BridgeError("INSUFFICIENT_MARGIN", "Not enough free margin")
                request = {
                    "action": self.mt5.TRADE_ACTION_DEAL, "symbol": symbol, "volume": round(volume, 8),
                    "type": self.mt5.ORDER_TYPE_BUY if quote["side"] == "BUY" else self.mt5.ORDER_TYPE_SELL,
                    "price": quote["price"], "sl": quote["stopLoss"], "tp": quote["takeProfit"] or 0.0,
                    "deviation": self.config.deviation_points, "magic": self.config.magic,
                    "comment": comment_for(client_id), "type_time": self.mt5.ORDER_TIME_GTC,
                    "type_filling": self._filling(info),
                }
                if not self.journal.begin(client_id, key, fingerprint):
                    raise BridgeError("DUPLICATE_ORDER", "This order is already being processed", 409)
                state, details = self._check_and_send(request)
                if state == "FILLED":
                    opened = [p for p in (self.mt5.positions_get(symbol=symbol) or ())
                              if p.magic == self.config.magic]
                    details["positionTicket"] = str(opened[-1].ticket) if opened else None
                    # A fill without a stop must never stay open.
                    unprotected = [p for p in opened if not p.sl]
                    if unprotected:
                        closed = [self._close_position(p)[0] for p in unprotected]
                        details["warning"] = ("Broker did not attach the stop-loss; position closed"
                                              if all(s == "FILLED" for s in closed) else
                                              "UNPROTECTED POSITION: close it manually in MetaTrader 5 now")
                self.journal.finish(client_id, state, details)
        return {"clientOrderId": client_id, "state": state, **details, "idempotent": False}

    def status(self, client_id: str) -> dict:
        """Looks up an order; for uncertain ones, searches the broker for evidence it executed."""
        entry = self.journal.get(client_id) if isinstance(client_id, str) else None
        if entry is None:
            return {"clientOrderId": client_id, "state": "NOT_FOUND"}
        if entry["state"] not in ("PENDING", "UNKNOWN"):
            return {"clientOrderId": client_id, "state": entry["state"], **entry["result"]}
        with self._lock:
            _, account = self._ensure()
            if self._account_key(account) == entry["account"]:
                comment = comment_for(client_id)
                found = next((p for p in self._positions() if p.comment == comment), None)
                evidence = None if found is None else {"positionTicket": str(found.ticket)}
                if evidence is None:
                    now = self._clock()
                    deals = self.mt5.history_deals_get(
                        dt.datetime.fromtimestamp(now - 7 * 86400, dt.timezone.utc),
                        dt.datetime.fromtimestamp(now + 2 * 86400, dt.timezone.utc)) or ()
                    deal = next((d for d in deals if d.comment == comment), None)
                    evidence = None if deal is None else {"deal": str(deal.ticket)}
                if evidence is not None:
                    self.journal.finish(client_id, "FILLED", {**evidence, "reason": "Reconciled with broker"})
                    return {"clientOrderId": client_id, "state": "FILLED", **evidence}
        return {"clientOrderId": client_id, "state": "UNKNOWN", **entry["result"]}

    def resolve_not_executed(self, body: dict) -> dict:
        """Owner confirms, after checking the terminal, that an uncertain order never executed."""
        client_id = body.get("clientOrderId")
        if body.get("confirmation") != "CONFIRMED NOT EXECUTED":
            raise BridgeError("CONFIRMATION_REQUIRED", "Check MetaTrader 5, then confirm explicitly", 400)
        with self._trade_lock:
            current = self.status(client_id)
            if current["state"] == "UNKNOWN":
                self.journal.finish(client_id, "REJECTED", {"reason": "Owner confirmed it was not executed"})
                current = self.status(client_id)
        return current

    def _find(self, ticket) -> object:
        if not isinstance(ticket, str) or not ticket.isdigit():
            raise BridgeError("INVALID_REQUEST", "ticket must be a string of digits", 400)
        found = self.mt5.positions_get(ticket=int(ticket))
        if not found:
            raise BridgeError("POSITION_NOT_OPEN", "No open position with that ticket", 404)
        return found[0]

    def _close_position(self, p):
        info = self._symbol(p.symbol)
        tick = self.mt5.symbol_info_tick(p.symbol)
        if tick is None:
            return "REJECTED", {"reason": "No quote"}
        buy = p.type == self.mt5.POSITION_TYPE_BUY
        return self._check_and_send({
            "action": self.mt5.TRADE_ACTION_DEAL, "position": p.ticket, "symbol": p.symbol, "volume": p.volume,
            "type": self.mt5.ORDER_TYPE_SELL if buy else self.mt5.ORDER_TYPE_BUY,
            "price": tick.bid if buy else tick.ask, "deviation": self.config.deviation_points,
            "magic": self.config.magic, "comment": "jps-close", "type_time": self.mt5.ORDER_TIME_GTC,
            "type_filling": self._filling(info),
        })

    def close(self, body: dict) -> dict:
        with self._trade_lock, self._lock:
            self._require_trading()
            position = self._find(body.get("ticket"))
            state, details = self._close_position(position)
            if details.get("retcode") == 10010:  # only part of the volume was closed
                state, details = "PARTIAL", {**details, "reason": "Only part of the position closed; check and retry"}
        return {"ticket": body.get("ticket"), "state": state, **details}

    def modify(self, body: dict) -> dict:
        """Changes SL/TP. A stop may only be added or moved to reduce risk, never widened or removed."""
        with self._trade_lock, self._lock:
            self._require_trading()
            p = self._find(body.get("ticket"))
            info = self._symbol(p.symbol)
            buy = p.type == self.mt5.POSITION_TYPE_BUY
            stop, take = p.sl, p.tp
            if body.get("stopLoss") is not None:
                stop = round(_positive(body["stopLoss"], "stopLoss"), info.digits)
                if p.sl and ((buy and stop < p.sl) or (not buy and stop > p.sl)):
                    raise BridgeError("STOP_WIDENING_BLOCKED", "A stop can only be tightened")
                tick = self.mt5.symbol_info_tick(p.symbol)
                if tick is None or (buy and stop >= tick.bid) or (not buy and stop <= tick.ask):
                    raise BridgeError("INVALID_STOP_SIDE", "Stop loss is on the wrong side of the market", 400)
            if "takeProfit" in body:
                take = 0.0 if body["takeProfit"] is None else round(
                    _positive(body["takeProfit"], "takeProfit"), info.digits)
                if take and ((buy and take <= p.price_current) or (not buy and take >= p.price_current)):
                    raise BridgeError("INVALID_TAKE_PROFIT", "Take profit is on the wrong side of the market", 400)
            if stop == p.sl and take == p.tp:
                raise BridgeError("NO_CHANGES", "Nothing to change", 400)
            state, details = self._check_and_send({
                "action": self.mt5.TRADE_ACTION_SLTP, "position": p.ticket, "symbol": p.symbol,
                "sl": stop, "tp": take, "magic": self.config.magic,
            })
        return {"ticket": body.get("ticket"), "state": state, **details}
