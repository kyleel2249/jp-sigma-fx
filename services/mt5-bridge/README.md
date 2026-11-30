# JP SIGMA FX — Self-hosted MT5 bridge

This Windows-hosted FastAPI service connects to a locally installed MetaTrader 5 terminal using the official `MetaTrader5` Python package. It exposes the narrow REST contract consumed by `services/worker/src/mt5.ts`; broker credentials and terminal access remain on the Windows host.

## Requirements

- Windows 10/11 or Windows Server (64-bit)
- MetaTrader 5 desktop terminal installed and the broker's demo account provisioned
- Python 3.11 (64-bit)
- A private network tunnel or HTTPS reverse proxy in front of the bridge; do not expose port 8787 directly to the public internet

## Install

```powershell
cd services/mt5-bridge
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

Set a unique `MT5_BRIDGE_TOKEN`, `MT5_LOGIN`, `MT5_PASSWORD`, `MT5_SERVER`, and optional `MT5_TERMINAL_PATH` in `.env`. Run the terminal in the same Windows session and ensure the broker account is logged in. Keep Windows and the terminal awake; configure automatic restart after updates.

```powershell
uvicorn app:app --host 127.0.0.1 --port 8787
```

Put an authenticated HTTPS reverse proxy / VPN in front of localhost. The Worker must reach that private HTTPS URL. Configure Worker secrets `SELF_HOSTED_MT5_BASE_URL`, `SELF_HOSTED_MT5_TOKEN`, and `SELF_HOSTED_MT5_ACCOUNT_ID`. Set `MT5_PROVIDER=SELF_HOSTED` to route execution through this bridge. `MT5_API_BASE_URL`, `MT5_API_TOKEN`, and `MT5_ACCOUNT_ID` remain the independent MetaApi configuration. `MT5_PROVIDER` selects the default execution account; read-only chart endpoints accept `provider=METAAPI` or `provider=SELF_HOSTED` to switch feeds.

## API contract

The bridge implements `/users/current/accounts/{accountId}/account-information`, `/symbols/symbols`, `/symbols/{symbol}/specification`, `/symbols/{symbol}/current-price`, `/symbols/{symbol}/current-candles/{timeframe}`, `/historical-market-data/symbols/{symbol}/timeframes/{timeframe}/candles`, `/positions`, and `/trade`.

Every request requires `auth-token: <MT5_BRIDGE_TOKEN>`. The account ID in the path is checked against `MT5_LOGIN`. Symbol names are broker-native (for example `EURUSD.a`); the bridge never rewrites them.

## Safety

- Start with a broker demo account. The bridge submits orders to whichever account the terminal is logged into.
- Use a dedicated trading account and Windows user; never grant withdrawals or unrelated desktop access.
- Use a long random token, TLS, firewall/VPN allow-listing and rotate the token if exposed.
- The app enforces its own lot/spread/risk checks, but broker-side stop-loss and margin rules still apply.
- A network timeout after order submission is an uncertain result. Do not retry blindly; reconcile the position/order in MT5 first.
- The bridge is a single-terminal adapter, not a high-availability terminal cluster. Keep monitoring and restart supervision in place.
