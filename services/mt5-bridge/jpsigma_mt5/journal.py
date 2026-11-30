"""Durable idempotency journal. An intent is written BEFORE the order is sent to the broker."""
from __future__ import annotations

import json
import sqlite3
import threading
import time

UNRESOLVED = ("PENDING", "UNKNOWN")


class Journal:
    def __init__(self, path: str):
        self._lock = threading.Lock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._db.execute("PRAGMA synchronous=FULL")
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS intents(client_order_id TEXT PRIMARY KEY, account TEXT NOT NULL, "
            "request TEXT NOT NULL, state TEXT NOT NULL, result TEXT NOT NULL DEFAULT '{}', updated_at REAL NOT NULL)"
        )

    def get(self, client_order_id: str) -> dict | None:
        with self._lock:
            row = self._db.execute(
                "SELECT client_order_id,account,request,state,result FROM intents WHERE client_order_id=?",
                (client_order_id,),
            ).fetchone()
        if row is None:
            return None
        return {"clientOrderId": row[0], "account": row[1], "request": json.loads(row[2]),
                "state": row[3], "result": json.loads(row[4])}

    def begin(self, client_order_id: str, account: str, request: dict) -> bool:
        with self._lock:
            cursor = self._db.execute(
                "INSERT OR IGNORE INTO intents(client_order_id,account,request,state,updated_at) VALUES(?,?,?,'PENDING',?)",
                (client_order_id, account, json.dumps(request, sort_keys=True), time.time()),
            )
        return cursor.rowcount == 1

    def finish(self, client_order_id: str, state: str, result: dict) -> None:
        with self._lock:
            self._db.execute(
                "UPDATE intents SET state=?,result=?,updated_at=? WHERE client_order_id=?",
                (state, json.dumps(result), time.time(), client_order_id),
            )

    def unresolved(self, account: str) -> list[str]:
        with self._lock:
            rows = self._db.execute(
                "SELECT client_order_id FROM intents WHERE account=? AND state IN (?,?)", (account, *UNRESOLVED)
            ).fetchall()
        return [r[0] for r in rows]

    def close(self) -> None:
        with self._lock:
            self._db.close()
