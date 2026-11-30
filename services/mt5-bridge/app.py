"""Authenticated REST bridge to one locally running MetaTrader 5 terminal.

The route shape intentionally mirrors the small subset of MetaApi REST used by JP SIGMA FX.
Run on Windows with the official MetaTrader5 Python package installed.
"""
from __future__ import annotations

import asyncio
import os
import time
from dotenv import load_dotenv

load_dotenv()
from datetime import datetime, timezone
from typing import Any

import MetaTrader5 as mt5
from fastapi import FastAPI, Header, HTTPException, Query
from pydantic import BaseModel

TOKEN = os.environ.get("MT5_BRIDGE_TOKEN", "")
LOGIN = int(os.environ.get("MT5_LOGIN", "0") or "0")
PASSWORD = os.environ.get("MT5_PASSWORD", "")
SERVER = os.environ.get("MT5_SERVER", "")
TERMINAL_PATH = os.environ.get("MT5_TERMINAL_PATH") or None
app = FastAPI(title="JP SIGMA FX MT5 Bridge", version="1.0.0")
MT5_REQUEST_LOCK = asyncio.Lock()


@app.middleware("http")
async def serialize_terminal_requests(request, call_next):
    # MetaTrader5's local terminal API is not designed for concurrent command execution.
    async with MT5_REQUEST_LOCK:
        return await call_next(request)
TIMEFRAMES = {
    "1m": mt5.TIMEFRAME_M1, "5m": mt5.TIMEFRAME_M5, "15m": mt5.TIMEFRAME_M15,
    "30m": mt5.TIMEFRAME_M30, "1h": mt5.TIMEFRAME_H1, "4h": mt5.TIMEFRAME_H4,
    "1d": mt5.TIMEFRAME_D1, "1w": mt5.TIMEFRAME_W1, "1mn": mt5.TIMEFRAME_MN1,
}
TRADE_ACTIONS = {"ORDER_TYPE_BUY": mt5.ORDER_TYPE_BUY, "ORDER_TYPE_SELL": mt5.ORDER_TYPE_SELL}


def utc_iso(epoch: int | float | None) -> str | None:
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z") if epoch else None


def require_auth(auth_token: str | None) -> None:
    if not TOKEN or not auth_token or not __import__("hmac").compare_digest(auth_token, TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized")


def ensure_terminal() -> None:
    if not mt5.initialize(path=TERMINAL_PATH, login=LOGIN or None, password=PASSWORD or None, server=SERVER or None):
        raise HTTPException(status_code=503, detail=f"MT5 initialize failed: {mt5.last_error()}")
    info = mt5.account_info()
    if info is None:
        raise HTTPException(status_code=503, detail=f"MT5 account unavailable: {mt5.last_error()}")
    if LOGIN and int(info.login) != LOGIN:
        raise HTTPException(status_code=503, detail="The active terminal account does not match MT5_LOGIN")


def account_id_guard(account_id: str) -> None:
    if LOGIN and account_id != str(LOGIN):
        raise HTTPException(status_code=404, detail="Account not found")


def account_info() -> Any:
    ensure_terminal()
    return mt5.account_info()


def symbol_info(symbol: str) -> Any:
    ensure_terminal()
    info = mt5.symbol_info(symbol)
    if info is None:
        raise HTTPException(status_code=404, detail=f"Unknown broker symbol: {symbol}")
    if not info.visible and not mt5.symbol_select(symbol, True):
        raise HTTPException(status_code=422, detail=f"Could not select symbol: {symbol}")
    return info


def timeframe(value: str) -> int:
    tf = TIMEFRAMES.get(value)
    if tf is None:
        raise HTTPException(status_code=400, detail="Unsupported timeframe")
    return tf


def candle_payload(symbol: str, tf: str, row: Any) -> dict[str, Any]:
    return {
        "symbol": symbol, "timeframe": tf, "time": utc_iso(int(row["time"])),
        "brokerTime": datetime.fromtimestamp(int(row["time"])).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3],
        "open": float(row["open"]), "high": float(row["high"]), "low": float(row["low"]),
        "close": float(row["close"]), "tickVolume": int(row["tick_volume"]),
        "spread": int(row["spread"]), "volume": int(row["real_volume"]),
    }


@app.get("/health")
def health():
    return {"ok": True, "service": "jp-sigma-fx-mt5-bridge", "time": utc_iso(time.time())}


@app.get("/users/current/accounts/{account_id}/account-information")
def account_information(account_id: str, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id)
    a = account_info()
    return {"platform": "mt5", "broker": a.company, "server": a.server, "currency": a.currency,
            "balance": float(a.balance), "equity": float(a.equity), "freeMargin": float(a.margin_free),
            "leverage": int(a.leverage), "tradeAllowed": bool(a.trade_allowed), "investorMode": bool(a.trade_expert is False),
            "login": str(a.login)}


@app.get("/users/current/accounts/{account_id}/symbols/symbols")
def symbols(account_id: str, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id); ensure_terminal()
    return [s.name for s in (mt5.symbols_get() or [])]


@app.get("/users/current/accounts/{account_id}/symbols/{symbol}/specification")
def specification(account_id: str, symbol: str, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id); s = symbol_info(symbol)
    return {"symbol": s.name, "minVolume": float(s.volume_min), "maxVolume": float(s.volume_max),
            "volumeStep": float(s.volume_step), "contractSize": float(s.trade_contract_size),
            "tickSize": float(s.trade_tick_size), "digits": int(s.digits),
            "profitCurrency": s.currency_profit, "baseCurrency": s.currency_base}


@app.get("/users/current/accounts/{account_id}/symbols/{symbol}/current-price")
def current_price(account_id: str, symbol: str, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id); symbol_info(symbol)
    tick = mt5.symbol_info_tick(symbol)
    if tick is None: raise HTTPException(status_code=503, detail="No current tick")
    return {"symbol": symbol, "bid": float(tick.bid), "ask": float(tick.ask), "time": utc_iso(tick.time_msc / 1000)}


@app.get("/users/current/accounts/{account_id}/symbols/{symbol}/current-candles/{tf}")
def current_candle(account_id: str, symbol: str, tf: str, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id); symbol_info(symbol); period = timeframe(tf)
    rows = mt5.copy_rates_from_pos(symbol, period, 0, 1)
    if rows is None or len(rows) == 0: raise HTTPException(status_code=503, detail=f"No candle data: {mt5.last_error()}")
    return candle_payload(symbol, tf, rows[-1])


@app.get("/users/current/accounts/{account_id}/historical-market-data/symbols/{symbol}/timeframes/{tf}/candles")
def historical_candles(account_id: str, symbol: str, tf: str, limit: int = Query(default=100, ge=1, le=1000),
                        startTime: str | None = None, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id); symbol_info(symbol); period = timeframe(tf)
    if startTime:
        try: stamp = datetime.fromisoformat(startTime.replace("Z", "+00:00")).timestamp()
        except ValueError: raise HTTPException(status_code=400, detail="Invalid startTime")
        rows = mt5.copy_rates_from(symbol, period, datetime.fromtimestamp(stamp), limit)
    else:
        rows = mt5.copy_rates_from_pos(symbol, period, 0, limit)
    if rows is None: raise HTTPException(status_code=503, detail=f"History unavailable: {mt5.last_error()}")
    return [candle_payload(symbol, tf, row) for row in rows]


@app.get("/users/current/accounts/{account_id}/positions")
def positions(account_id: str, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id); ensure_terminal()
    out = []
    for p in (mt5.positions_get() or []):
        out.append({"id": str(p.ticket), "symbol": p.symbol,
                    "type": "POSITION_TYPE_SELL" if p.type == mt5.POSITION_TYPE_SELL else "POSITION_TYPE_BUY",
                    "volume": float(p.volume), "openPrice": float(p.price_open), "currentPrice": float(p.price_current),
                    "stopLoss": float(p.sl), "takeProfit": float(p.tp), "profit": float(p.profit),
                    "clientId": p.comment, "time": utc_iso(p.time)})
    return out


class TradeRequest(BaseModel):
    actionType: str
    symbol: str | None = None
    volume: float | None = None
    stopLoss: float | None = None
    takeProfit: float | None = None
    clientId: str | None = None
    comment: str | None = None
    positionId: str | None = None


@app.post("/users/current/accounts/{account_id}/trade")
def trade(account_id: str, body: TradeRequest, auth_token: str | None = Header(default=None, alias="auth-token")):
    require_auth(auth_token); account_id_guard(account_id); ensure_terminal()
    if body.actionType == "POSITION_CLOSE_ID":
        try: ticket = int(body.positionId or "")
        except ValueError: raise HTTPException(status_code=400, detail="Invalid position id")
        pos = mt5.positions_get(ticket=ticket)
        if not pos: return {"numericCode": 10036, "stringCode": "TRADE_RETCODE_POSITION_CLOSED", "message": "Position not found"}
        p = pos[0]; tick = mt5.symbol_info_tick(p.symbol)
        if tick is None: raise HTTPException(status_code=503, detail="No current quote")
        s = symbol_info(p.symbol)
        fill = mt5.ORDER_FILLING_IOC if (s.filling_mode & 2) else mt5.ORDER_FILLING_FOK if (s.filling_mode & 1) else mt5.ORDER_FILLING_RETURN
        request = {"action": mt5.TRADE_ACTION_DEAL, "position": ticket, "symbol": p.symbol, "volume": float(p.volume),
                   "type": mt5.ORDER_TYPE_BUY if p.type == mt5.POSITION_TYPE_SELL else mt5.ORDER_TYPE_SELL,
                   "price": float(tick.ask if p.type == mt5.POSITION_TYPE_SELL else tick.bid),
                   "deviation": 20, "type_time": mt5.ORDER_TIME_GTC, "type_filling": fill,
                   "comment": "JPSigmaFX-close"}
    else:
        action = TRADE_ACTIONS.get(body.actionType)
        if action is None or not body.symbol or not body.volume or body.volume <= 0:
            raise HTTPException(status_code=400, detail="Unsupported or incomplete order")
        s = symbol_info(body.symbol); tick = mt5.symbol_info_tick(body.symbol)
        if tick is None: raise HTTPException(status_code=503, detail="No current quote")
        fill = mt5.ORDER_FILLING_IOC if (s.filling_mode & 2) else mt5.ORDER_FILLING_FOK if (s.filling_mode & 1) else mt5.ORDER_FILLING_RETURN
        request = {"action": mt5.TRADE_ACTION_DEAL, "symbol": body.symbol, "volume": float(body.volume), "type": action,
                   "price": float(tick.ask if action == mt5.ORDER_TYPE_BUY else tick.bid), "deviation": 20,
                   "type_time": mt5.ORDER_TIME_GTC, "type_filling": fill,
                   "sl": float(body.stopLoss or 0), "tp": float(body.takeProfit or 0),
                   "comment": (body.clientId or body.comment or "JPSigmaFX")[:31]}
    result = mt5.order_send(request)
    if result is None: raise HTTPException(status_code=503, detail=f"order_send failed: {mt5.last_error()}")
    code = int(result.retcode)
    success = code in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_PLACED, mt5.TRADE_RETCODE_DONE_PARTIAL)
    return {"numericCode": code, "stringCode": "TRADE_RETCODE_DONE" if success else f"TRADE_RETCODE_{code}",
            "message": result.comment, "orderId": str(result.order), "positionId": str(result.order)}
