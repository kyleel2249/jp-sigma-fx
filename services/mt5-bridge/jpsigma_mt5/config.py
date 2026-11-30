"""Bridge configuration from environment variables (optionally loaded from a .env file)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

MIN_SECRET_LENGTH = 32


class ConfigError(ValueError):
    pass


def load_env_file(path: Path, env: dict[str, str]) -> None:
    """Adds KEY=VALUE lines to env. Variables already set in the real environment win."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        env.setdefault(key.strip(), value)


@dataclass(frozen=True)
class Config:
    secret: str
    host: str = "127.0.0.1"
    port: int = 8765
    terminal_path: str | None = None
    login: int | None = None
    password: str | None = None
    server: str | None = None
    magic: int = 22492026
    max_volume: float = 1.0
    max_risk_pct: float = 1.0
    max_positions: int = 5
    deviation_points: int = 20
    allowed_symbols: frozenset[str] = frozenset()
    server_utc_offset_minutes: int | None = None
    journal_path: str = "mt5-bridge-journal.sqlite3"

    @staticmethod
    def from_env(env: dict[str, str]) -> "Config":
        def text(name: str) -> str | None:
            return env.get(name, "").strip() or None

        def number(name: str, default, cast, low, high):
            raw = text(name)
            if raw is None:
                return default
            try:
                value = cast(raw)
            except ValueError as exc:
                raise ConfigError(f"{name} must be a number") from exc
            if not low <= value <= high:
                raise ConfigError(f"{name} must be between {low} and {high}")
            return value

        secret = text("MT5_BRIDGE_SECRET") or ""
        if len(secret) < MIN_SECRET_LENGTH:
            raise ConfigError(f"MT5_BRIDGE_SECRET must be at least {MIN_SECRET_LENGTH} characters")
        login = number("MT5_LOGIN", None, int, 1, 2**63 - 1)
        password, server = text("MT5_PASSWORD"), text("MT5_SERVER")
        if login is not None and not (password and server):
            raise ConfigError("MT5_LOGIN also needs MT5_PASSWORD and MT5_SERVER")
        symbols = frozenset(s.strip() for s in (text("MT5_ALLOWED_SYMBOLS") or "").split(",") if s.strip())
        return Config(
            secret=secret,
            host=text("MT5_BRIDGE_HOST") or "127.0.0.1",
            port=number("MT5_BRIDGE_PORT", 8765, int, 1, 65535),
            terminal_path=text("MT5_TERMINAL_PATH"),
            login=login,
            password=password,
            server=server,
            magic=number("MT5_MAGIC", 22492026, int, 1, 2**31 - 1),
            max_volume=number("MT5_MAX_VOLUME", 1.0, float, 0.001, 1000.0),
            max_risk_pct=number("MT5_MAX_RISK_PCT", 1.0, float, 0.01, 2.0),
            max_positions=number("MT5_MAX_POSITIONS", 5, int, 1, 20),
            deviation_points=number("MT5_DEVIATION_POINTS", 20, int, 0, 1000),
            allowed_symbols=symbols,
            server_utc_offset_minutes=number("MT5_SERVER_UTC_OFFSET_MINUTES", None, int, -840, 840),
            journal_path=text("MT5_JOURNAL_PATH") or "mt5-bridge-journal.sqlite3",
        )


def load_config(env_file: Path | None = None) -> Config:
    env = dict(os.environ)
    load_env_file(env_file or Path(".env"), env)
    return Config.from_env(env)
