export type MarketVenue = "BINANCE" | "BITGET";

export interface MarketInstrument {
  venue: MarketVenue;
  symbol: string;
  baseAsset: string;
  quoteAsset: "USDT";
  contractType: "PERPETUAL";
  status: string;
  quantityStep: string | null;
  minimumQuantity: string | null;
  maximumQuantity: string | null;
  priceTick: string | null;
  minimumNotional: string | null;
  maximumLeverage: string | null;
  metadata: Record<string, unknown>;
}

const BINANCE_INFO = "https://fapi.binance.com/fapi/v1/exchangeInfo";
const BITGET_INFO = "https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES";

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
function positiveDecimal(value: unknown): string | null {
  const result = typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  return /^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(result) && Number(result) > 0 ? result : null;
}
function binanceInstrument(raw: Record<string, unknown>): MarketInstrument | null {
  if (raw.contractType !== "PERPETUAL" || raw.quoteAsset !== "USDT" || raw.marginAsset !== "USDT") return null;
  const symbol = text(raw.symbol);
  const baseAsset = text(raw.baseAsset);
  if (!symbol || !baseAsset || !/^[A-Z0-9]{2,40}USDT$/.test(symbol)) return null;
  const filters = Array.isArray(raw.filters) ? raw.filters as Record<string, unknown>[] : [];
  const price = filters.find((f) => f.filterType === "PRICE_FILTER");
  const lot = filters.find((f) => f.filterType === "MARKET_LOT_SIZE") ?? filters.find((f) => f.filterType === "LOT_SIZE");
  const notional = filters.find((f) => f.filterType === "MIN_NOTIONAL" || f.filterType === "NOTIONAL");
  return {
    venue: "BINANCE", symbol, baseAsset, quoteAsset: "USDT", contractType: "PERPETUAL",
    status: text(raw.status) ?? "UNKNOWN",
    quantityStep: positiveDecimal(lot?.stepSize), minimumQuantity: positiveDecimal(lot?.minQty),
    maximumQuantity: positiveDecimal(lot?.maxQty), priceTick: positiveDecimal(price?.tickSize),
    minimumNotional: positiveDecimal(notional?.notional ?? notional?.minNotional),
    maximumLeverage: positiveDecimal(raw.maxLeverage),
    metadata: { onboardDate: raw.onboardDate ?? null, deliveryDate: raw.deliveryDate ?? null },
  };
}
function bitgetInstrument(raw: Record<string, unknown>): MarketInstrument | null {
  if (raw.quoteCoin !== "USDT" || raw.symbolType !== "perpetual") return null;
  const symbol = text(raw.symbol);
  const baseAsset = text(raw.baseCoin) ?? (symbol?.endsWith("USDT") ? symbol.slice(0, -4) : null);
  if (!symbol || !baseAsset || !/^[A-Z0-9]{2,40}USDT$/.test(symbol)) return null;
  const pricePlace = Number(raw.pricePlace);
  const endStep = text(raw.priceEndStep);
  let priceTick: string | null = null;
  if (endStep && /^[1-9][0-9]*$/.test(endStep) && Number.isInteger(pricePlace) && pricePlace >= 0 && pricePlace <= 18) {
    priceTick = pricePlace === 0 ? endStep :
      endStep.length <= pricePlace ? "0." + "0".repeat(pricePlace - endStep.length) + endStep :
      endStep.slice(0, endStep.length - pricePlace) + "." + endStep.slice(endStep.length - pricePlace);
  }
  return {
    venue: "BITGET", symbol, baseAsset, quoteAsset: "USDT", contractType: "PERPETUAL",
    status: text(raw.symbolStatus) ?? "UNKNOWN",
    quantityStep: positiveDecimal(raw.sizeMultiplier), minimumQuantity: positiveDecimal(raw.minTradeNum),
    maximumQuantity: positiveDecimal(raw.maxMarketOrderQty ?? raw.maxOrderQty), priceTick,
    minimumNotional: positiveDecimal(raw.minTradeUSDT), maximumLeverage: positiveDecimal(raw.maxLever),
    metadata: { makerFeeRate: raw.makerFeeRate ?? null, takerFeeRate: raw.takerFeeRate ?? null, fundInterval: raw.fundInterval ?? null },
  };
}

export function normalizeInstrumentCatalog(venue: MarketVenue, payload: Record<string, unknown>): MarketInstrument[] {
  if (venue === "BINANCE") {
    if (!Array.isArray(payload.symbols)) throw new Error("INVALID_BINANCE_EXCHANGE_INFO");
    return (payload.symbols as Record<string, unknown>[])
      .map(binanceInstrument).filter((item): item is MarketInstrument => item !== null)
      .sort((a,b) => a.symbol.localeCompare(b.symbol));
  }
  if (payload.code !== "00000" || !Array.isArray(payload.data)) throw new Error("INVALID_BITGET_CONTRACTS");
  return (payload.data as Record<string, unknown>[])
    .map(bitgetInstrument).filter((item): item is MarketInstrument => item !== null)
    .sort((a,b) => a.symbol.localeCompare(b.symbol));
}

export async function fetchInstrumentCatalog(
  venue: MarketVenue,
  fetcher: typeof fetch = fetch,
): Promise<MarketInstrument[]> {
  const response = await fetcher(venue === "BINANCE" ? BINANCE_INFO : BITGET_INFO, {
    method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("EXCHANGE_CATALOG_UNAVAILABLE");
  const payload = await response.json() as Record<string, unknown>;
  return normalizeInstrumentCatalog(venue, payload);
}

export async function syncInstrumentCatalog(
  db: D1Database,
  venue: MarketVenue,
  fetcher: typeof fetch = fetch,
): Promise<{ venue: MarketVenue; count: number; syncedAt: string }> {
  const instruments = await fetchInstrumentCatalog(venue, fetcher);
  if (instruments.length === 0) throw new Error("EMPTY_EXCHANGE_CATALOG");
  const syncedAt = new Date().toISOString();
  for (let offset = 0; offset < instruments.length; offset += 40) {
    const chunk = instruments.slice(offset, offset + 40);
    await db.batch(chunk.map((item) => db.prepare(
      "INSERT INTO market_instruments(venue,symbol,base_asset,quote_asset,contract_type,status,quantity_step,minimum_quantity,maximum_quantity,price_tick,minimum_notional,maximum_leverage,metadata_json,synced_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(venue,symbol) DO UPDATE SET base_asset=excluded.base_asset,quote_asset=excluded.quote_asset,contract_type=excluded.contract_type,status=excluded.status,quantity_step=excluded.quantity_step,minimum_quantity=excluded.minimum_quantity,maximum_quantity=excluded.maximum_quantity,price_tick=excluded.price_tick,minimum_notional=excluded.minimum_notional,maximum_leverage=excluded.maximum_leverage,metadata_json=excluded.metadata_json,synced_at=excluded.synced_at",
    ).bind(item.venue,item.symbol,item.baseAsset,item.quoteAsset,item.contractType,item.status,item.quantityStep,item.minimumQuantity,item.maximumQuantity,item.priceTick,item.minimumNotional,item.maximumLeverage,JSON.stringify(item.metadata),syncedAt)));
  }
  await db.prepare(
    "INSERT INTO market_catalog_sync(venue,synced_at,instrument_count,last_error) VALUES(?,?,?,NULL) ON CONFLICT(venue) DO UPDATE SET synced_at=excluded.synced_at,instrument_count=excluded.instrument_count,last_error=NULL",
  ).bind(venue,syncedAt,instruments.length).run();
  await db.prepare(
    "UPDATE market_instruments SET status='OFFLINE',synced_at=? WHERE venue=? AND synced_at<>?",
  ).bind(syncedAt,venue,syncedAt).run();
  return { venue, count: instruments.length, syncedAt };
}

export function isTradableInstrument(item: Pick<MarketInstrument,"venue"|"status">): boolean {
  return item.venue === "BINANCE" ? item.status === "TRADING" : item.status === "normal";
}
