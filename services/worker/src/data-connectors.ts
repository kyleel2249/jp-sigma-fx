export type DataProvider =
  | "FRED" | "ALPACA" | "FMP" | "TOKENOMIST" | "ALPHAVANTAGE"
  | "FINNHUB" | "QUIVER" | "INFURA" | "COINMARKETCAP"
  | "COINGECKO" | "COINMARKETCAL" | "LIQUID_TRADE";

export interface DataEnv {
  FRED_API_KEY?: string;
  ALPACA_API_KEY_ID?: string;
  ALPACA_API_SECRET_KEY?: string;
  FMP_API_KEY?: string;
  TOKENOMIST_API_KEY?: string;
  ALPHAVANTAGE_API_KEY?: string;
  FINNHUB_API_KEY?: string;
  QUIVER_API_KEY?: string;
  INFURA_API_KEY?: string;
  COINMARKETCAP_API_KEY?: string;
  COINGECKO_API_KEY?: string;
  COINMARKETCAL_API_KEY?: string;
}

type ProviderConfig = {
  name: DataProvider;
  label: string;
  secretNames: string[];
  capabilities: string[];
  mode: "api" | "public" | "pending" | "mcp_manual";
  note?: string;
};

export const DATA_PROVIDERS: ProviderConfig[] = [
  { name: "FRED", label: "Federal Reserve Economic Data", secretNames: ["FRED_API_KEY"], capabilities: ["macro_economic_series"], mode: "api" },
  { name: "ALPACA", label: "Alpaca Market Data", secretNames: ["ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY"], capabilities: ["crypto_quotes", "fx_candles"], mode: "api" },
  { name: "FMP", label: "Financial Modeling Prep", secretNames: ["FMP_API_KEY"], capabilities: ["quotes", "company_news", "financial_data"], mode: "api" },
  { name: "TOKENOMIST", label: "Tokenomist", secretNames: ["TOKENOMIST_API_KEY"], capabilities: ["token_unlocks", "vesting", "emissions"], mode: "api", note: "API access is plan-gated; Tokenomist data is non-redistributable except under its Enterprise commercial license." },
  { name: "ALPHAVANTAGE", label: "Alpha Vantage", secretNames: ["ALPHAVANTAGE_API_KEY"], capabilities: ["fx_candles", "crypto_data", "news_sentiment", "macro_data"], mode: "api" },
  { name: "FINNHUB", label: "Finnhub", secretNames: ["FINNHUB_API_KEY"], capabilities: ["quotes", "forex", "crypto", "market_news"], mode: "api" },
  { name: "QUIVER", label: "Quiver Quantitative", secretNames: ["QUIVER_API_KEY"], capabilities: ["alternative_data", "government_trading", "insider_activity"], mode: "api", note: "Plan and use restrictions apply; commercial use requires a commercial plan." },
  { name: "INFURA", label: "Infura", secretNames: ["INFURA_API_KEY"], capabilities: ["ethereum_json_rpc", "onchain_network_data"], mode: "api" },
  { name: "COINMARKETCAP", label: "CoinMarketCap", secretNames: ["COINMARKETCAP_API_KEY"], capabilities: ["crypto_quotes", "market_metrics", "ohlcv"], mode: "api" },
  { name: "COINGECKO", label: "CoinGecko", secretNames: [], capabilities: ["crypto_quotes", "market_metrics", "dex_data"], mode: "public", note: "Uses public API access when no Demo API key is configured; a key may be added for higher limits." },
  { name: "COINMARKETCAL", label: "CoinMarketCal", secretNames: ["COINMARKETCAL_API_KEY"], capabilities: ["crypto_events", "event_calendar"], mode: "api" },
  {
    name: "LIQUID_TRADE", label: "Liquid.trade", secretNames: [],
    capabilities: ["market_research", "funding_rates", "open_interest", "liquidation_maps", "news"],
    mode: "mcp_manual",
    note: "Co-Invest OAuth currently grants both read and trade scopes. It is not connected to this backend because a read-only scope cannot be enforced. No OAuth token is requested or stored.",
  },
];

const hasSecret = (env: DataEnv, key: string): boolean => {
  const value = env[key as keyof DataEnv];
  return typeof value === "string" && value.trim().length > 0;
};

export function getDataProviderStatus(env: DataEnv) {
  return DATA_PROVIDERS.map((provider) => {
    const configured = provider.secretNames.length === 0
      ? false
      : provider.secretNames.every((key) => hasSecret(env, key));
    return {
      provider: provider.name,
      label: provider.label,
      status: provider.mode === "mcp_manual" ? "SAFE_MANUAL_SETUP" : provider.mode === "pending" ? "ADAPTER_PENDING" : provider.mode === "public" ? "PUBLIC_ACCESS" : configured ? "CONFIGURED" : "NOT_CONFIGURED",
      configured: provider.mode === "public" || configured,
      requiredSecrets: provider.secretNames,
      capabilities: provider.capabilities,
      ...(provider.note ? { note: provider.note } : {}),
    };
  });
}

export class DataProviderError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = "DataProviderError";
  }
}

const safeSymbol = (value: string | null, fallback: string): string => {
  const candidate = value ?? fallback;
  if (!/^[A-Za-z0-9._-]{1,24}(?:\/[A-Za-z0-9._-]{1,24})?$/.test(candidate)) throw new DataProviderError("INVALID_SYMBOL", 400);
  return candidate;
};
const safeTicker = (value: string | null, fallback: string): string => {
  const candidate = value ?? fallback;
  if (!/^[A-Za-z0-9.-]{1,16}$/.test(candidate)) throw new DataProviderError("INVALID_SYMBOL", 400);
  return candidate;
};

async function requestJson(url: URL, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(8_000),
    headers: { accept: "application/json", ...init.headers },
  });
  if (!response.ok) throw new DataProviderError("UPSTREAM_PROVIDER_ERROR", 502);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > 1_000_000) throw new DataProviderError("UPSTREAM_RESPONSE_TOO_LARGE", 502);
  const body = await response.text();
  if (body.length > 1_000_000) throw new DataProviderError("UPSTREAM_RESPONSE_TOO_LARGE", 502);
  try { return JSON.parse(body) as unknown; }
  catch { throw new DataProviderError("UPSTREAM_INVALID_JSON", 502); }
}

export async function fetchProviderData(
  env: DataEnv,
  provider: string,
  resource: string,
  params: URLSearchParams,
): Promise<unknown> {
  const name = provider.toUpperCase() as DataProvider;
  const config = DATA_PROVIDERS.find((item) => item.name === name);
  if (!config) throw new DataProviderError("UNKNOWN_PROVIDER", 404);
  if (config.mode === "mcp_manual") throw new DataProviderError("READ_ONLY_OAUTH_NOT_AVAILABLE", 501);
  if (config.mode === "pending") throw new DataProviderError("PROVIDER_ENDPOINT_REQUIRES_VERIFIED_CONTRACT", 501);
  if (config.mode === "api" && !config.secretNames.every((key) => hasSecret(env, key))) throw new DataProviderError("PROVIDER_NOT_CONFIGURED", 503);

  const symbol = safeSymbol(params.get("symbol"), "BTC");
  switch (name) {
    case "FRED": {
      if (resource !== "series") throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      const series = safeSymbol(params.get("series_id"), "DGS10");
      const url = new URL("https://api.stlouisfed.org/fred/series/observations");
      url.search = new URLSearchParams({ series_id: series, api_key: env.FRED_API_KEY!, file_type: "json", sort_order: "desc", limit: "30" }).toString();
      return requestJson(url);
    }
    case "ALPACA": {
      if (resource !== "crypto_quote") throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      const url = new URL("https://data.alpaca.markets/v1beta3/crypto/us/latest/quotes");
      url.searchParams.set("symbols", symbol.includes("/") ? symbol : symbol === "BTC" ? "BTC/USD" : `${symbol}/USD`);
      return requestJson(url, { headers: { "APCA-API-KEY-ID": env.ALPACA_API_KEY_ID!, "APCA-API-SECRET-KEY": env.ALPACA_API_SECRET_KEY! } });
    }
    case "FMP": {
      if (resource !== "quote") throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      const url = new URL("https://financialmodelingprep.com/stable/quote");
      url.search = new URLSearchParams({ symbol, apikey: env.FMP_API_KEY! }).toString();
      return requestJson(url);
    }
    case "ALPHAVANTAGE": {
      const url = new URL("https://www.alphavantage.co/query");
      if (resource === "fx_daily") {
        const from = safeSymbol(params.get("from"), "EUR");
        const to = safeSymbol(params.get("to"), "USD");
        url.search = new URLSearchParams({ function: "FX_DAILY", from_symbol: from, to_symbol: to, outputsize: "compact", apikey: env.ALPHAVANTAGE_API_KEY! }).toString();
        return requestJson(url);
      }
      if (resource === "news") {
        const tickers = params.get("tickers");
        url.search = new URLSearchParams({
          function: "NEWS_SENTIMENT",
          ...(tickers ? { tickers: tickers.split(",").map((ticker) => safeSymbol(ticker, "BTC")).join(",") } : {}),
          limit: "50",
          apikey: env.ALPHAVANTAGE_API_KEY!,
        }).toString();
        return requestJson(url);
      }
      throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
    }
    case "FINNHUB": {
      if (resource === "quote") {
        const url = new URL("https://finnhub.io/api/v1/quote");
        url.search = new URLSearchParams({ symbol, token: env.FINNHUB_API_KEY! }).toString();
        return requestJson(url);
      }
      if (resource === "news") {
        const category = params.get("category") ?? "general";
        if (!["general", "forex", "crypto", "merger"].includes(category)) throw new DataProviderError("INVALID_CATEGORY", 400);
        const url = new URL("https://finnhub.io/api/v1/news");
        url.search = new URLSearchParams({ category, token: env.FINNHUB_API_KEY! }).toString();
        return requestJson(url);
      }
      throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
    }
    case "COINMARKETCAP": {
      if (resource !== "quote") throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      const url = new URL("https://pro-api.coinmarketcap.com/v1/cryptocurrency/quotes/latest");
      url.searchParams.set("symbol", symbol);
      return requestJson(url, { headers: { "X-CMC_PRO_API_KEY": env.COINMARKETCAP_API_KEY! } });
    }
    case "COINGECKO": {
      if (resource !== "price") throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      const id = safeSymbol(params.get("id"), "bitcoin").toLowerCase();
      const url = new URL("https://api.coingecko.com/api/v3/simple/price");
      url.search = new URLSearchParams({ ids: id, vs_currencies: "usd", include_24hr_change: "true" }).toString();
      if (env.COINGECKO_API_KEY) url.searchParams.set("x_cg_demo_api_key", env.COINGECKO_API_KEY);
      return requestJson(url);
    }
    case "TOKENOMIST": {
      const headers = { "x-api-key": env.TOKENOMIST_API_KEY! };
      if (resource === "tokens") {
        const url = new URL("https://api.tokenomist.ai/v5/token/list");
        const tokenIds = params.get("token_id");
        if (tokenIds) {
          const ids = tokenIds.split(",").map((id) => {
            if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new DataProviderError("INVALID_TOKEN_ID", 400);
            return id;
          });
          url.searchParams.set("tokenId", ids.join(","));
        }
        return requestJson(url, { headers });
      }
      if (resource === "upcoming_unlocks") {
        const url = new URL("https://api.tokenomist.ai/v5/unlock/events/upcoming");
        for (const key of ["start", "end"] as const) {
          const value = params.get(key);
          if (value) {
            if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))) throw new DataProviderError("INVALID_DATE", 400);
            url.searchParams.set(key, value);
          }
        }
        for (const key of ["minMarketCap", "minReleasedPercentage", "minTotalUnlockAmount", "minValueToMarketCap"] as const) {
          const value = params.get(key);
          if (value) {
            const number = Number(value);
            if (!Number.isFinite(number) || number < 0) throw new DataProviderError("INVALID_FILTER", 400);
            url.searchParams.set(key, String(number));
          }
        }
        const page = Math.max(0, Math.min(10_000, Number(params.get("page") ?? "0") || 0));
        const pageSize = Math.max(1, Math.min(100, Number(params.get("pageSize") ?? "20") || 20));
        url.searchParams.set("page", String(page));
        url.searchParams.set("pageSize", String(pageSize));
        return requestJson(url, { headers });
      }
      if (resource === "unlock_events") {
        const tokenId = params.get("token_id") ?? "";
        if (!/^[a-z0-9-]{1,64}$/.test(tokenId)) throw new DataProviderError("INVALID_TOKEN_ID", 400);
        const url = new URL(`https://api.tokenomist.ai/v5/unlock/events/${tokenId}`);
        for (const key of ["start", "end"] as const) {
          const value = params.get(key);
          if (value) {
            if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))) throw new DataProviderError("INVALID_DATE", 400);
            url.searchParams.set(key, value);
          }
        }
        const page = Math.max(0, Math.min(10_000, Number(params.get("page") ?? "0") || 0));
        const pageSize = Math.max(1, Math.min(100, Number(params.get("pageSize") ?? "20") || 20));
        url.searchParams.set("page", String(page));
        url.searchParams.set("pageSize", String(pageSize));
        return requestJson(url, { headers });
      }
      throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
    }
    case "QUIVER": {
      const url = new URL("https://api.quiverquant.com");
      if (resource === "congress_trading") {
        url.pathname = "/beta/live/congresstrading";
      } else if (resource === "congress_trading_by_ticker") {
        const ticker = safeTicker(params.get("symbol"), "AAPL");
        url.pathname = `/beta/historical/congresstrading/${ticker}`;
      } else {
        throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      }
      return requestJson(url, { headers: { authorization: `Bearer ${env.QUIVER_API_KEY!}` } });
    }
    case "COINMARKETCAL": {
      if (resource !== "events") throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      const url = new URL("https://api.coinmarketcal.com/v2/events");
      for (const key of ["coins", "categories", "keyword", "from", "to", "cursor"] as const) {
        const value = params.get(key);
        if (value) {
          if (value.length > (key === "cursor" ? 500 : 160)) throw new DataProviderError("INVALID_FILTER", 400);
          if (["from", "to"].includes(key) && (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)))) {
            throw new DataProviderError("INVALID_DATE", 400);
          }
          url.searchParams.set(key, value);
        }
      }
      const sortBy = params.get("sortBy") ?? "date_asc";
      if (!["date_asc", "date_desc", "created_desc", "created_desc_and_updated_desc"].includes(sortBy)) throw new DataProviderError("INVALID_SORT", 400);
      const limit = Math.max(1, Math.min(100, Number(params.get("limit") ?? "20") || 20));
      url.searchParams.set("sortBy", sortBy);
      url.searchParams.set("limit", String(limit));
      return requestJson(url, { headers: { "x-api-key": env.COINMARKETCAL_API_KEY! } });
    }
    case "INFURA": {
      if (resource !== "eth_block_number") throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
      const url = new URL(`https://mainnet.infura.io/v3/${env.INFURA_API_KEY}`);
      return requestJson(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "eth_blockNumber", params: [], id: 1 }),
      });
    }
    default:
      throw new DataProviderError("UNSUPPORTED_RESOURCE", 404);
  }
}
