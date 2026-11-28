export interface ContractRules {
  venue: "BINANCE" | "BITGET";
  symbol: string;
  quantityStep: string;
  minimumQuantity: string;
  maximumQuantity: string;
  priceTick: string;
  minimumNotional: string | null;
  trading: boolean;
}

export interface OrderPrecisionInput {
  quantity: string;
  referencePrice: string;
  stopPrice: string;
  takeProfitPrice: string | null;
}

export type PrecisionResult =
  | { valid: true }
  | { valid: false; code: string; field: string; reason: string };

interface DecimalValue { coefficient: bigint; scale: number }

function decimal(value: string): DecimalValue {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)(?:\\.([0-9]+))?$/.test(value)) {
    throw new Error("INVALID_DECIMAL");
  }
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > 18) throw new Error("DECIMAL_PRECISION_EXCEEDED");
  return { coefficient: BigInt(whole + fraction), scale: fraction.length };
}

function align(a: DecimalValue, b: DecimalValue): [bigint, bigint] {
  const scale = Math.max(a.scale, b.scale);
  return [
    a.coefficient * 10n ** BigInt(scale - a.scale),
    b.coefficient * 10n ** BigInt(scale - b.scale),
  ];
}

function compare(a: string, b: string): number {
  const [left, right] = align(decimal(a), decimal(b));
  return left < right ? -1 : left > right ? 1 : 0;
}

function multiple(value: string, step: string): boolean {
  const [candidate, increment] = align(decimal(value), decimal(step));
  return increment > 0n && candidate % increment === 0n;
}

function fail(code: string, field: string, reason: string): PrecisionResult {
  return { valid: false, code, field, reason };
}

export function validateOrderPrecision(rules: ContractRules, input: OrderPrecisionInput): PrecisionResult {
  if (!rules.trading) return fail("CONTRACT_NOT_TRADING", "symbol", "The exchange does not currently allow new positions on this contract.");
  try {
    for (const [field, value] of [
      ["quantity", input.quantity], ["referencePrice", input.referencePrice],
      ["stopPrice", input.stopPrice],
      ...(input.takeProfitPrice === null ? [] : [["takeProfitPrice", input.takeProfitPrice] as const]),
    ] as const) {
      const parsed = decimal(value);
      if (parsed.coefficient <= 0n) return fail("INVALID_ORDER_VALUE", field, "The value must be greater than zero.");
    }
    if (compare(input.quantity, rules.minimumQuantity) < 0) {
      return fail("QUANTITY_BELOW_MINIMUM", "quantity", "Quantity is below the exchange contract minimum.");
    }
    if (compare(input.quantity, rules.maximumQuantity) > 0) {
      return fail("QUANTITY_ABOVE_MAXIMUM", "quantity", "Quantity exceeds the exchange contract maximum.");
    }
    if (!multiple(input.quantity, rules.quantityStep)) {
      return fail("INVALID_QUANTITY_STEP", "quantity", "Quantity is not an exact multiple of the exchange quantity step.");
    }
    if (!multiple(input.referencePrice, rules.priceTick)) {
      return fail("INVALID_PRICE_TICK", "referencePrice", "Reference price does not match the exchange price tick.");
    }
    if (!multiple(input.stopPrice, rules.priceTick)) {
      return fail("INVALID_PRICE_TICK", "stopPrice", "Stop-loss price does not match the exchange price tick.");
    }
    if (input.takeProfitPrice !== null && !multiple(input.takeProfitPrice, rules.priceTick)) {
      return fail("INVALID_PRICE_TICK", "takeProfitPrice", "Take-profit price does not match the exchange price tick.");
    }
    if (rules.minimumNotional !== null) {
      const quantity = decimal(input.quantity);
      const price = decimal(input.referencePrice);
      const notional = {
        coefficient: quantity.coefficient * price.coefficient,
        scale: quantity.scale + price.scale,
      };
      const [actual, minimum] = align(notional, decimal(rules.minimumNotional));
      if (actual < minimum) return fail("MINIMUM_NOTIONAL", "quantity", "Order notional is below the exchange minimum.");
    }
    return { valid: true };
  } catch {
    return fail("INVALID_DECIMAL", "order", "Order values or exchange contract rules contain an invalid decimal.");
  }
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)(?:\\.[0-9]+)?$/.test(value)) {
    throw new Error("INVALID_CONTRACT_METADATA");
  }
  decimal(value);
  return value;
}

export function parseBinanceContractRules(symbolInfo: Record<string, unknown>): ContractRules {
  const symbol = typeof symbolInfo.symbol === "string" ? symbolInfo.symbol : "";
  if (!symbol || symbolInfo.contractType !== "PERPETUAL" || symbolInfo.quoteAsset !== "USDT") {
    throw new Error("UNSUPPORTED_CONTRACT");
  }
  const filters = Array.isArray(symbolInfo.filters) ? symbolInfo.filters as Record<string, unknown>[] : [];
  const price = filters.find((filter) => filter.filterType === "PRICE_FILTER");
  const lot = filters.find((filter) => filter.filterType === "MARKET_LOT_SIZE") ??
    filters.find((filter) => filter.filterType === "LOT_SIZE");
  const notional = filters.find((filter) => filter.filterType === "MIN_NOTIONAL" || filter.filterType === "NOTIONAL");
  if (!price || !lot) throw new Error("CONTRACT_FILTERS_MISSING");
  return {
    venue: "BINANCE",
    symbol,
    quantityStep: requiredString(lot.stepSize),
    minimumQuantity: requiredString(lot.minQty),
    maximumQuantity: requiredString(lot.maxQty),
    priceTick: requiredString(price.tickSize),
    minimumNotional: notional
      ? requiredString(notional.notional ?? notional.minNotional)
      : null,
    trading: symbolInfo.status === "TRADING",
  };
}

function bitgetPriceTick(priceEndStep: unknown, pricePlace: unknown): string {
  const step = requiredString(String(priceEndStep));
  if (!/^[1-9][0-9]*$/.test(step)) throw new Error("INVALID_CONTRACT_METADATA");
  const places = Number(pricePlace);
  if (!Number.isSafeInteger(places) || places < 0 || places > 18) throw new Error("INVALID_CONTRACT_METADATA");
  if (places === 0) return step;
  if (step.length <= places) return "0." + "0".repeat(places - step.length) + step;
  return step.slice(0, step.length - places) + "." + step.slice(step.length - places);
}

export function parseBitgetContractRules(contract: Record<string, unknown>): ContractRules {
  const symbol = typeof contract.symbol === "string" ? contract.symbol : "";
  if (!symbol || contract.quoteCoin !== "USDT" || contract.symbolType !== "perpetual") {
    throw new Error("UNSUPPORTED_CONTRACT");
  }
  const maximum = contract.maxMarketOrderQty ?? contract.maxOrderQty;
  return {
    venue: "BITGET",
    symbol,
    quantityStep: requiredString(String(contract.sizeMultiplier)),
    minimumQuantity: requiredString(String(contract.minTradeNum)),
    maximumQuantity: requiredString(String(maximum)),
    priceTick: bitgetPriceTick(contract.priceEndStep, contract.pricePlace),
    minimumNotional: contract.minTradeUSDT === undefined ? null : requiredString(String(contract.minTradeUSDT)),
    trading: contract.symbolStatus === "normal",
  };
}

export async function loadTestnetContractRules(
  venue: "BINANCE" | "BITGET",
  symbol: string,
  fetcher: typeof fetch = fetch,
): Promise<ContractRules> {
  if (!/^(XAUTUSDT|BTCUSDT|SOPHUSDT)$/.test(symbol)) throw new Error("UNSUPPORTED_CONTRACT");
  const url = venue === "BINANCE"
    ? "https://testnet.binancefuture.com/fapi/v1/exchangeInfo"
    : "https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=" + encodeURIComponent(symbol);
  let response: Response;
  try {
    response = await fetcher(url, { method: "GET", signal: AbortSignal.timeout(6_000) });
  } catch {
    throw new Error("CONTRACT_METADATA_UNAVAILABLE");
  }
  if (!response.ok) throw new Error("CONTRACT_METADATA_UNAVAILABLE");
  let payload: Record<string, unknown>;
  try { payload = await response.json() as Record<string, unknown>; }
  catch { throw new Error("INVALID_CONTRACT_METADATA"); }
  if (venue === "BINANCE") {
    const symbols = Array.isArray(payload.symbols) ? payload.symbols as Record<string, unknown>[] : [];
    const info = symbols.find((item) => item.symbol === symbol);
    if (!info) throw new Error("CONTRACT_NOT_LISTED");
    return parseBinanceContractRules(info);
  }
  if (payload.code !== "00000" || !Array.isArray(payload.data)) throw new Error("CONTRACT_METADATA_UNAVAILABLE");
  const info = (payload.data as Record<string, unknown>[]).find((item) => item.symbol === symbol);
  if (!info) throw new Error("CONTRACT_NOT_LISTED");
  return parseBitgetContractRules(info);
}
