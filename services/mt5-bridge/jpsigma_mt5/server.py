"""Signed HTTP API. Every request must carry an HMAC-SHA256 signature made with the shared secret."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from .terminal import BridgeError, Terminal

log = logging.getLogger("mt5-bridge")
MAX_BODY = 8 * 1024
WINDOW_S = 30
NONCE_RE = re.compile(r"^[A-Za-z0-9-]{16,64}$")


def sign(secret: str, method: str, target: str, timestamp: str, nonce: str, body: bytes) -> str:
    message = "\n".join([method.upper(), target, timestamp, nonce, hashlib.sha256(body).hexdigest()])
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()


class Authenticator:
    def __init__(self, secret: str, clock=time.time):
        self.secret, self.clock = secret, clock
        self._seen: dict[str, float] = {}
        self._lock = threading.Lock()

    def verify(self, method: str, target: str, headers, body: bytes) -> bool:
        timestamp = headers.get("x-jps-timestamp", "")
        nonce = headers.get("x-jps-nonce", "")
        signature = headers.get("x-jps-signature", "")
        if not (timestamp.isascii() and timestamp.isdigit() and NONCE_RE.match(nonce) and signature.isascii()):
            return False
        now = self.clock()
        if abs(now - int(timestamp)) > WINDOW_S:
            return False
        if not hmac.compare_digest(sign(self.secret, method, target, timestamp, nonce, body), signature):
            return False
        with self._lock:
            self._seen = {n: t for n, t in self._seen.items() if now - t <= 2 * WINDOW_S}
            if nonce in self._seen:
                return False
            self._seen[nonce] = now
        return True


def route(terminal: Terminal, method: str, path: str, query: dict[str, str], body: dict):
    def whole(name: str, default: int) -> int:
        try:
            return int(query.get(name, default))
        except ValueError as exc:
            raise BridgeError("INVALID_REQUEST", f"{name} must be a whole number", 400) from exc

    if method == "GET":
        if path == "/account":
            return terminal.account()
        if path == "/symbols":
            return {"symbols": terminal.symbols(query.get("search", ""), whole("limit", 50))}
        if path == "/candles":
            return terminal.candles(query.get("symbol", ""), query.get("interval", "1m"), whole("limit", 100))
        if path == "/positions":
            return {"positions": terminal.positions()}
        if path == "/stats":
            return terminal.stats()
        if path == "/orders/status":
            return terminal.status(query.get("clientOrderId", ""))
    if method == "POST":
        handlers = {"/orders/preview": terminal.preview, "/orders": terminal.place,
                    "/orders/resolve": terminal.resolve_not_executed,
                    "/positions/close": terminal.close, "/positions/modify": terminal.modify}
        if path in handlers:
            return handlers[path](body)
    raise BridgeError("NOT_FOUND", "Unknown route", 404)


def make_server(terminal: Terminal, host: str, port: int, secret: str) -> ThreadingHTTPServer:
    auth = Authenticator(secret)

    class Handler(BaseHTTPRequestHandler):
        server_version = "jps-mt5-bridge"
        sys_version = ""
        timeout = 15

        def _reply(self, status: int, payload: dict) -> None:
            data = json.dumps(payload, allow_nan=False).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("cache-control", "no-store")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _handle(self, method: str) -> None:
            try:
                length = self.headers.get("content-length", "0")
                if not length.isdigit() or int(length) > MAX_BODY:
                    return self._reply(413, {"error": "BODY_TOO_LARGE"})
                raw = self.rfile.read(int(length))
                if not auth.verify(method, self.path, self.headers, raw):
                    return self._reply(401, {"error": "UNAUTHORIZED"})
                parts = urlsplit(self.path)
                query = {k: v[0] for k, v in parse_qs(parts.query).items()}
                body = {}
                if raw:
                    try:
                        body = json.loads(raw)
                    except ValueError:
                        return self._reply(400, {"error": "INVALID_JSON"})
                    if not isinstance(body, dict):
                        return self._reply(400, {"error": "INVALID_JSON"})
                self._reply(200, route(terminal, method, parts.path, query, body))
            except BridgeError as exc:
                self._reply(exc.status, {"error": exc.code, "reason": exc.reason})
            except Exception:
                log.exception("Unhandled error for %s %s", method, urlsplit(self.path).path)
                self._reply(500, {"error": "BRIDGE_INTERNAL_ERROR"})

        def do_GET(self):
            self._handle("GET")

        def do_POST(self):
            self._handle("POST")

        def log_message(self, fmt, *args):  # never log headers, bodies or query strings
            log.debug("%s %s", self.command, urlsplit(self.path).path)

    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    return server
