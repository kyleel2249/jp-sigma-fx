# Configure LLM providers in Cloudflare

1. Open the Cloudflare dashboard and select the `jp-sigma-fx-api` Worker.
2. Open **Settings → Variables and Secrets**.
3. Add each API key below as an encrypted **Secret** (not a plain variable):
   - `OPENAI_API_KEY`
   - `GEMINI_API_KEY`
   - `ANTHROPIC_API_KEY`
   - `GROK_API_KEY`
4. Add non-secret model/configuration values as Worker variables:
   - `OPENAI_MODEL`, `GEMINI_MODEL`, `ANTHROPIC_MODEL`, `GROK_MODEL` (only for providers whose key is configured)
   - `LLM_ENABLED=false`
   - `LLM_PRIMARY_PROVIDER=OPENAI`
   - `LLM_FALLBACK_PROVIDERS=GEMINI,CLAUDE,GROK,OPENAI`
   - `LLM_DAILY_REQUEST_LIMIT=5`
   - `LLM_TIMEOUT_MS=15000`
5. Deploy the Worker again after changing its variables/secrets.
6. Verify the authenticated `GET /v1/ai/status` response. Do not send keys in chat or GitHub issues.

**Important:** Leave `LLM_ENABLED=false` until provider spending limits are configured and a single-provider smoke test has been completed. Then enable only the providers you intend to pay for. A fallback provider may incur a separate charge.
