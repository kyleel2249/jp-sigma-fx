# JP SIGMA FX LLM integration

## Safety and activation

The provider gateway is analysis-only. It cannot submit, amend, or close orders. The deterministic risk engine and emergency stop remain authoritative. LLM calls are disabled unless `LLM_ENABLED=true` is deliberately configured on the Cloudflare Worker. No provider key is required to deploy the code.

## Supported providers

Set a provider API key and its model as Worker secrets/variables:

| Provider | Secret | Model variable | Suggested starting model |
| --- | --- | --- | --- |
| OpenAI | `OPENAI_API_KEY` | `OPENAI_MODEL` | Choose a low-cost text model available to your API project |
| Google Gemini | `GEMINI_API_KEY` | `GEMINI_MODEL` | `gemini-3.8-flash` |
| Anthropic Claude | `ANTHROPIC_API_KEY` | `ANTHROPIC_MODEL` | Choose a low-cost Haiku model available to your account |
| xAI Grok | `GROK_API_KEY` | `GROK_MODEL` | Choose a low-cost Grok model available to your account |

Model availability and prices depend on each provider account and can change. Check each provider's current model and pricing page before enabling requests. A key alone is not enough: the matching model variable must also be set.

Set these Worker variables:
- `LLM_ENABLED=false` initially; change to `true` only after reviewing provider pricing and setting provider-side spending limits.
- `LLM_PRIMARY_PROVIDER=OPENAI` (OPENAI, GEMINI, CLAUDE, or GROK)
- `LLM_FALLBACK_PROVIDERS=GEMINI,CLAUDE,GROK,OPENAI`
- `LLM_DAILY_REQUEST_LIMIT=5` (per authenticated user, rolling 24-hour window; hard maximum 50)
- `LLM_TIMEOUT_MS=15000` (bounded by the Worker between 2 and 25 seconds)

Provider API keys must be stored as encrypted Cloudflare Worker secrets, never in GitHub source, app configuration, or the mobile app. Model names and non-secret controls are Worker variables.

## API

- `GET /v1/ai/status`: authenticated provider readiness and remaining per-user daily request allowance; never returns secrets.
- `POST /v1/ai/analyze`: authenticated analysis request.

Example request:
```json
{
  "task": "MARKET_REVIEW",
  "venue": "BINANCE",
  "symbol": "BTCUSDT",
  "question": "What would invalidate the current short-term bias?"
}
```

Only supported venue/symbol pairs are accepted. The backend loads the latest quote itself and rejects missing or stale market data. The user cannot inject a replacement price or a system prompt. The model receives a bounded question and sanitized market/account context.

## Cost and deployment

The integration is disabled by default. Calls are user-initiated, capped per user, have bounded input/output, and use provider fallback only when configured. Fallback can incur usage charges at another provider. Cloudflare deployment does not create or fund provider accounts. Provider API usage may be billable even when Cloudflare Workers remains on its Free plan.
