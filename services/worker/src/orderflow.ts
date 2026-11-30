import { atr, clamp, ema, type Bar } from "./ta.js";

// ---------- types
export interface Level { price: number; qty: number }
export interface Book { bids: Level[]; asks: Level[] }
/** One executed trade. `buy` is true when the aggressor (taker) was the buyer. */
export interface FlowTrade { time: number; price: number; qty: number; buy: boolean }
export type Side = "BUY" | "SELL";

export const FLOW_CFG = {
  wallMultiple: 4, wallMinShare: 0.08, wallMaxDistBps: 60, wallBucketBps: 1.5, minWallBuckets: 5,
  imbalanceLambdaBps: 12, deltaWindowMs: 5 * 60_000, minTrades: 20, maxTradeAgeMs: 120_000,
  entryScore: 45, confirmedScore: 55, highScore: 65, maxSpreadBps: 15, minRewardRisk: 1.5,
  weights: { imbalance: 0.25, walls: 0.15, delta: 0.25, events: 0.15, mtf: 0.20 },
  tfWeights: { "5m": 1, "15m": 2, "1h": 3, "4h": 4 } as Record<string, number>,
};
export type FlowCfg = typeof FLOW_CFG;

// ---------- order book
/** Sorts, drops invalid levels and rejects crossed books. Bids descending, asks ascending. */
export function normalizeBook(book: Book): Book | null {
  const clean = (ls: Level[]) => ls.filter((l) => Number.isFinite(l.price) && l.price > 0 && Number.isFinite(l.qty) && l.qty > 0);
  const bids = clean(book.bids).sort((a, b) => b.price - a.price), asks = clean(book.asks).sort((a, b) => a.price - b.price);
  if (!bids.length || !asks.length || bids[0]!.price >= asks[0]!.price) return null;
  return { bids, asks };
}
export const midPrice = (b: Book): number => (b.bids[0]!.price + b.asks[0]!.price) / 2;
export const bookSpreadBps = (b: Book): number => ((b.asks[0]!.price - b.bids[0]!.price) / midPrice(b)) * 10_000;
const notional = (ls: Level[]): number => ls.reduce((s, l) => s + l.price * l.qty, 0);
const ratio = (b: number, a: number): number => (b + a > 0 ? (b - a) / (b + a) : 0);

export interface Imbalance { top5: number; top10: number; top25: number; ranged: number; weighted: number; bidDepth: number; askDepth: number; rangeBps: number }
/** Order-book imbalance in [-1, 1] (+ = more resting bids). `weighted` discounts levels by distance from mid so spoofy far-away size counts less. */
export function bookImbalance(book: Book, cfg: FlowCfg = FLOW_CFG, rangeBps = 25): Imbalance {
  const mid = midPrice(book), dist = (l: Level) => (Math.abs(l.price - mid) / mid) * 10_000;
  const within = (ls: Level[]) => ls.filter((l) => dist(l) <= rangeBps);
  const w = (ls: Level[]) => ls.reduce((s, l) => s + l.price * l.qty * Math.exp(-dist(l) / cfg.imbalanceLambdaBps), 0);
  const bd = within(book.bids), ad = within(book.asks);
  return {
    top5: ratio(notional(book.bids.slice(0, 5)), notional(book.asks.slice(0, 5))),
    top10: ratio(notional(book.bids.slice(0, 10)), notional(book.asks.slice(0, 10))),
    top25: ratio(notional(book.bids.slice(0, 25)), notional(book.asks.slice(0, 25))),
    ranged: ratio(notional(bd), notional(ad)),
    weighted: ratio(w(book.bids), w(book.asks)),
    bidDepth: notional(bd), askDepth: notional(ad), rangeBps,
  };
}

export interface Wall { side: "BID" | "ASK"; price: number; qty: number; notional: number; distanceBps: number; multiple: number; share: number }
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

/** Liquidity walls: price clusters whose resting size is a large multiple of the side's typical cluster and a meaningful share of side depth. */
export function detectWalls(book: Book, cfg: FlowCfg = FLOW_CFG): { bids: Wall[]; asks: Wall[] } {
  const mid = midPrice(book);
  const side = (levels: Level[], kind: "BID" | "ASK"): Wall[] => {
    const buckets = new Map<number, { n: number; q: number }>();
    for (const l of levels) {
      const d = (Math.abs(l.price - mid) / mid) * 10_000;
      if (d > cfg.wallMaxDistBps) continue;
      const key = Math.floor(d / cfg.wallBucketBps), b = buckets.get(key) ?? { n: 0, q: 0 };
      b.n += l.price * l.qty; b.q += l.qty; buckets.set(key, b);
    }
    if (buckets.size < cfg.minWallBuckets) return [];
    const vals = [...buckets.values()].map((b) => b.n), base = median(vals), total = vals.reduce((a, b) => a + b, 0);
    if (!(base > 0)) return [];
    const walls: Wall[] = [];
    for (const [, b] of buckets) {
      if (b.n < cfg.wallMultiple * base || b.n < cfg.wallMinShare * total) continue;
      const price = b.n / b.q;
      walls.push({ side: kind, price, qty: b.q, notional: b.n, distanceBps: (Math.abs(price - mid) / mid) * 10_000, multiple: b.n / base, share: b.n / total });
    }
    return walls.sort((x, y) => x.distanceBps - y.distanceBps).slice(0, 3);
  };
  return { bids: side(book.bids, "BID"), asks: side(book.asks, "ASK") };
}

// ---------- volume delta
export interface Delta {
  buyVol: number; sellVol: number; delta: number; ratio: number; trades: number; windowMs: number; lastTradeTime: number;
  firstHalf: number; secondHalf: number; acceleration: number; largeDelta: number; largeShare: number;
  cvd: number[]; firstPrice: number; lastPrice: number; priceChangeBps: number;
}
/** Aggressor-side volume delta over the most recent window (notional). `ratio` is delta divided by total volume, in [-1, 1]. */
export function volumeDelta(trades: FlowTrade[], windowMs = FLOW_CFG.deltaWindowMs, buckets = 12, minTrades = FLOW_CFG.minTrades): Delta | null {
  const valid = trades.filter((t) => Number.isFinite(t.time) && t.price > 0 && t.qty > 0).sort((a, b) => a.time - b.time);
  if (!valid.length) return null;
  const end = valid[valid.length - 1]!.time, start = end - windowMs;
  const w = valid.filter((t) => t.time >= start);
  if (w.length < minTrades) return null;
  const n = (t: FlowTrade) => t.price * t.qty;
  let buy = 0, sell = 0;
  for (const t of w) { if (t.buy) buy += n(t); else sell += n(t); }
  const half = start + windowMs / 2, h1 = w.filter((t) => t.time < half), h2 = w.filter((t) => t.time >= half);
  const r = (ts: FlowTrade[]) => { const b = ts.filter((t) => t.buy).reduce((s, t) => s + n(t), 0), a = ts.filter((t) => !t.buy).reduce((s, t) => s + n(t), 0); return ratio(b, a); };
  const sizes = w.map(n).sort((a, b) => a - b), p95 = sizes[Math.floor(sizes.length * 0.95)] ?? Infinity;
  const large = w.filter((t) => n(t) >= p95), largeTotal = large.reduce((s, t) => s + n(t), 0);
  const cvd: number[] = []; let run = 0;
  for (let i = 0; i < buckets; i++) {
    const lo = start + (windowMs * i) / buckets, hi = start + (windowMs * (i + 1)) / buckets;
    for (const t of w) if (t.time >= lo && (t.time < hi || (i === buckets - 1 && t.time <= hi))) run += t.buy ? n(t) : -n(t);
    cvd.push(run);
  }
  const first = w[0]!.price, last = w[w.length - 1]!.price;
  return {
    buyVol: buy, sellVol: sell, delta: buy - sell, ratio: ratio(buy, sell), trades: w.length, windowMs, lastTradeTime: end,
    firstHalf: r(h1), secondHalf: r(h2), acceleration: r(h2) - r(h1), largeDelta: r(large), largeShare: buy + sell > 0 ? largeTotal / (buy + sell) : 0,
    cvd, firstPrice: first, lastPrice: last, priceChangeBps: ((last - first) / first) * 10_000,
  };
}

// ---------- absorption and rejection
export interface FlowEvent { kind: "ABSORPTION" | "REJECTION"; side: Side; strength: number; detail: string }

/** Absorption: heavy one-sided aggression that fails to move price. Aggressive selling that price shrugs off (esp. into a bid wall) is bullish; the mirror is bearish. */
export function detectAbsorption(delta: Delta, walls: { bids: Wall[]; asks: Wall[] }, atrBps: number): FlowEvent[] {
  const out: FlowEvent[] = [], tol = Math.max(3, atrBps * 0.35);
  const consider = (side: Side, effort: number, againstMove: number, wall: Wall | undefined) => {
    if (effort < 0.2) return;
    const held = 1 - clamp(againstMove / tol, 0, 1);            // 1 = price did not move against the absorbed side at all
    if (held <= 0) return;
    const strength = 0.5 * clamp((effort - 0.2) / 0.4, 0, 1) + 0.3 * held + (wall && wall.distanceBps <= 40 ? 0.2 : 0);
    if (strength < 0.3) return;
    out.push({ kind: "ABSORPTION", side, strength: clamp(strength, 0, 1),
      detail: (side === "BUY" ? "Selling absorbed" : "Buying absorbed") + ": delta " + (delta.ratio * 100).toFixed(0) + "%, price " + (delta.priceChangeBps >= 0 ? "+" : "") + delta.priceChangeBps.toFixed(1) + " bps" + (wall && wall.distanceBps <= 40 ? ", " + wall.side.toLowerCase() + " wall nearby" : "") });
  };
  if (delta.ratio < 0) consider("BUY", -delta.ratio, Math.max(0, -delta.priceChangeBps), walls.bids[0]);
  if (delta.ratio > 0) consider("SELL", delta.ratio, Math.max(0, delta.priceChangeBps), walls.asks[0]);
  return out;
}

/** Rejection: a recent closed bar with a long wick into a level on above-average volume that closed away from the extreme. */
export function detectRejection(bars: Bar[], walls: { bids: Wall[]; asks: Wall[] }, lookback = 3): FlowEvent[] {
  const closed = bars.slice(0, -1);                                  // the last bar is still forming
  if (closed.length < 25) return [];
  const avgVol = closed.slice(-23, -3).reduce((s, b) => s + (b.volume ?? 0), 0) / 20;
  const out: FlowEvent[] = [], decay = [1, 0.7, 0.5];
  for (let k = 0; k < lookback; k++) {
    const b = closed[closed.length - 1 - k]!, range = b.high - b.low;
    if (!(range > 0)) continue;
    const lower = (Math.min(b.open, b.close) - b.low) / range, upper = (b.high - Math.max(b.open, b.close)) / range;
    const closePos = (b.close - b.low) / range, volRatio = avgVol > 0 && b.volume !== undefined ? b.volume / avgVol : 1;
    const volScore = clamp((volRatio - 1) / 1.5, 0, 1);
    const near = (w: Wall | undefined, px: number) => (w && (Math.abs(px - w.price) / px) * 10_000 <= 15 ? 0.2 : 0);
    if (lower >= 0.6 && closePos >= 0.6 && volRatio >= 1.2) {
      const s = decay[k]! * clamp(0.5 * clamp((lower - 0.5) / 0.4, 0, 1) + 0.3 * volScore + near(walls.bids[0], b.low), 0, 1);
      if (s >= 0.3) out.push({ kind: "REJECTION", side: "BUY", strength: s, detail: "Lower-wick rejection (" + (lower * 100).toFixed(0) + "% wick, " + volRatio.toFixed(1) + "x volume)" });
    }
    if (upper >= 0.6 && closePos <= 0.4 && volRatio >= 1.2) {
      const s = decay[k]! * clamp(0.5 * clamp((upper - 0.5) / 0.4, 0, 1) + 0.3 * volScore + near(walls.asks[0], b.high), 0, 1);
      if (s >= 0.3) out.push({ kind: "REJECTION", side: "SELL", strength: s, detail: "Upper-wick rejection (" + (upper * 100).toFixed(0) + "% wick, " + volRatio.toFixed(1) + "x volume)" });
    }
  }
  return out.sort((a, b) => b.strength - a.strength).slice(0, 2);
}

// ---------- multi-timeframe trend
export type Dir = "UP" | "DOWN" | "FLAT";
export interface TfTrend { tf: string; dir: Dir; weight: number; ema20: number; ema50: number; slopeBps: number }
export interface Mtf { perTf: TfTrend[]; bias: number }

export function tfTrend(bars: Bar[]): { dir: Dir; ema20: number; ema50: number; slopeBps: number } | null {
  if (bars.length < 60) return null;
  const closes = bars.map((b) => b.close), e20 = ema(closes, 20), e50 = ema(closes, 50), i = closes.length - 1;
  const a = e20[i], b = e50[i], prev = e20[i - 5];
  if (a == null || b == null || prev == null) return null;
  const slopeBps = ((a - prev) / prev) * 10_000, px = closes[i]!;
  const dir: Dir = a > b && px > a && slopeBps > 0 ? "UP" : a < b && px < a && slopeBps < 0 ? "DOWN" : "FLAT";
  return { dir, ema20: a, ema50: b, slopeBps };
}
export function mtfTrend(tfBars: Record<string, Bar[]>, weights: Record<string, number> = FLOW_CFG.tfWeights): Mtf {
  const perTf: TfTrend[] = [];
  for (const [tf, weight] of Object.entries(weights)) {
    const t = tfBars[tf] ? tfTrend(tfBars[tf]!) : null;
    if (t) perTf.push({ tf, weight, ...t });
  }
  const sw = perTf.reduce((s, t) => s + t.weight, 0);
  const bias = sw ? perTf.reduce((s, t) => s + t.weight * (t.dir === "UP" ? 1 : t.dir === "DOWN" ? -1 : 0), 0) / sw : 0;
  return { perTf, bias };
}
/** A side is confirmed when the weighted bias agrees (>= 0.34), at least two timeframes agree, and neither the 1h nor the 4h opposes it. */
export function mtfConfirms(m: Mtf, side: Side): { ok: boolean; detail: string } {
  const want: Dir = side === "BUY" ? "UP" : "DOWN", against: Dir = side === "BUY" ? "DOWN" : "UP";
  if (m.perTf.length < 2) return { ok: false, detail: "Not enough timeframes loaded" };
  const agree = m.perTf.filter((t) => t.dir === want).length, highOpp = m.perTf.find((t) => (t.tf === "1h" || t.tf === "4h") && t.dir === against);
  const signed = side === "BUY" ? m.bias : -m.bias;
  if (highOpp) return { ok: false, detail: highOpp.tf + " trend opposes the trade" };
  if (signed < 0.34 || agree < 2) return { ok: false, detail: agree + " of " + m.perTf.length + " timeframes agree (bias " + m.bias.toFixed(2) + ")" };
  return { ok: true, detail: agree + " of " + m.perTf.length + " timeframes agree (bias " + m.bias.toFixed(2) + ")" };
}

// ---------- trade plan
export interface Plan { valid: boolean; reason?: string; side: Side; entry: number; stop: number; takeProfit: number; rewardRisk: number; stopDistanceBps: number }
/** Stop beyond the nearest protective wall (or a volatility floor); target at the nearest opposing wall or 2R. Rejects plans below the minimum reward/risk. */
export function buildPlan(side: Side, mid: number, spreadBps: number, walls: { bids: Wall[]; asks: Wall[] }, atrPrice: number, cfg: FlowCfg = FLOW_CFG): Plan {
  const dir = side === "BUY" ? 1 : -1;
  const minDist = Math.max(1.2 * atrPrice, mid * 0.0015, mid * (spreadBps / 10_000) * 2);
  const protect = (side === "BUY" ? walls.bids : walls.asks)[0], block = (side === "BUY" ? walls.asks : walls.bids)[0];
  let stopDist = minDist;
  if (protect && protect.distanceBps <= 80) {
    const cand = Math.abs(mid - protect.price) + 0.25 * atrPrice;
    if (cand > minDist && cand <= 3 * minDist) stopDist = cand;
  }
  const stop = mid - dir * stopDist, risk = stopDist;
  let tp = mid + dir * 2 * risk, note: string | undefined;
  if (block) {
    const wallTp = block.price - dir * 0.1 * atrPrice, rr = Math.abs(wallTp - mid) / risk;
    if (rr >= cfg.minRewardRisk) tp = mid + dir * Math.min(Math.abs(wallTp - mid), 4 * risk);
    else if (Math.abs(block.price - mid) < 2 * risk) { return { valid: false, reason: "Opposing wall blocks the path (reward/risk " + rr.toFixed(2) + ")", side, entry: mid, stop, takeProfit: wallTp, rewardRisk: rr, stopDistanceBps: (stopDist / mid) * 10_000 }; }
  }
  const rewardRisk = Math.abs(tp - mid) / risk;
  return { valid: rewardRisk >= cfg.minRewardRisk && stop > 0 && tp > 0, ...(note ? { reason: note } : {}), side, entry: mid, stop, takeProfit: tp, rewardRisk, stopDistanceBps: (stopDist / mid) * 10_000 };
}

// ---------- scoring
export interface FlowInputs {
  book: Book | null; trades: FlowTrade[]; bars1m: Bar[]; tfBars: Record<string, Bar[]>; now: number;
}
export interface Component { key: "imbalance" | "walls" | "delta" | "events" | "mtf"; label: string; score: number; weight: number; reasons: string[] }
export interface Gate { name: string; ok: boolean; detail: string }
export interface FlowAnalysis {
  ok: boolean; direction: "BULLISH" | "BEARISH" | "NEUTRAL"; composite: number; grade: "NONE" | "EARLY" | "CONFIRMED" | "HIGH";
  side: Side | null; confidence: number; components: Component[]; gates: Gate[]; warnings: string[];
  mid: number | null; spreadBps: number | null; atr: number | null;
  imbalance: Imbalance | null; walls: { bids: Wall[]; asks: Wall[] }; delta: Delta | null; events: FlowEvent[]; mtf: Mtf; plan: Plan | null;
}

const sgn = (v: number): number => (v > 0.1 ? 1 : v < -0.1 ? -1 : 0);

/** Combines book imbalance, liquidity walls, volume delta, absorption/rejection and multi-timeframe trend into one explainable score,
 *  then applies hard gates (freshness, spread, agreement, trend confirmation, plan quality). Pure and deterministic. */
export function analyzeOrderFlow(inp: FlowInputs, cfg: FlowCfg = FLOW_CFG): FlowAnalysis {
  const warnings: string[] = [], gates: Gate[] = [];
  const book = inp.book ? normalizeBook(inp.book) : null;
  if (!book) warnings.push("Order book unavailable or crossed");
  const imb = book ? bookImbalance(book, cfg) : null, walls = book ? detectWalls(book, cfg) : { bids: [], asks: [] };
  const mid = book ? midPrice(book) : null, spread = book ? bookSpreadBps(book) : null;
  const delta = volumeDelta(inp.trades, cfg.deltaWindowMs, 12, cfg.minTrades);
  if (!delta) warnings.push("Not enough recent trades for volume delta");
  const atr5 = atr(inp.tfBars["5m"] ?? [], 14), atr1 = atr(inp.bars1m, 14), atrPrice = atr5 ?? atr1;
  const atrBps = atrPrice && mid ? (atrPrice / mid) * 10_000 : 10;
  const events: FlowEvent[] = [...(delta ? detectAbsorption(delta, walls, atrBps) : []), ...detectRejection(inp.bars1m, walls)];
  const mtf = mtfTrend(inp.tfBars, cfg.tfWeights);
  if (mtf.perTf.length < 2) warnings.push("Fewer than two timeframes had enough candles");

  const comps: Component[] = [];
  const W = cfg.weights;
  { // imbalance
    const s = imb ? clamp(imb.weighted / 0.45, -1, 1) : 0;
    comps.push({ key: "imbalance", label: "Order book imbalance", score: s, weight: W.imbalance,
      reasons: imb ? ["Weighted " + imb.weighted.toFixed(2) + ", top 5 " + imb.top5.toFixed(2) + ", top 25 " + imb.top25.toFixed(2)] : ["No book"] });
  }
  { // walls
    const strength = (w: Wall | undefined) => (w ? w.multiple / (1 + w.distanceBps / 25) : 0);
    const sb = strength(walls.bids[0]), sa = strength(walls.asks[0]);
    const reasons: string[] = [];
    if (walls.bids[0]) reasons.push("Bid wall " + walls.bids[0].multiple.toFixed(1) + "x at " + walls.bids[0].distanceBps.toFixed(0) + " bps");
    if (walls.asks[0]) reasons.push("Ask wall " + walls.asks[0].multiple.toFixed(1) + "x at " + walls.asks[0].distanceBps.toFixed(0) + " bps");
    comps.push({ key: "walls", label: "Liquidity walls", score: clamp((sb - sa) / 6, -1, 1), weight: W.walls, reasons: reasons.length ? reasons : ["No significant walls"] });
  }
  { // delta
    const s = delta ? clamp(delta.ratio / 0.35, -1, 1) * 0.7 + clamp(delta.acceleration / 0.3, -1, 1) * 0.15 + clamp(delta.largeDelta / 0.4, -1, 1) * 0.15 : 0;
    comps.push({ key: "delta", label: "Volume delta", score: clamp(s, -1, 1), weight: W.delta,
      reasons: delta ? ["Delta " + (delta.ratio * 100).toFixed(0) + "% of volume, trend " + (delta.acceleration >= 0 ? "rising" : "falling") + ", large trades " + (delta.largeDelta * 100).toFixed(0) + "%"] : ["Insufficient trades"] });
  }
  { // absorption / rejection
    const bull = Math.max(0, ...events.filter((e) => e.side === "BUY").map((e) => e.strength)), bear = Math.max(0, ...events.filter((e) => e.side === "SELL").map((e) => e.strength));
    comps.push({ key: "events", label: "Absorption and rejection", score: clamp(bull - bear, -1, 1), weight: W.events, reasons: events.length ? events.map((e) => e.detail) : ["No absorption or rejection"] });
  }
  comps.push({ key: "mtf", label: "Multi-timeframe trend", score: clamp(mtf.bias, -1, 1), weight: W.mtf,
    reasons: mtf.perTf.length ? mtf.perTf.map((t) => t.tf + " " + (t.dir === "UP" ? "up" : t.dir === "DOWN" ? "down" : "flat")) : ["No timeframe data"] });

  const composite = Math.round(comps.reduce((s, c) => s + c.score * c.weight, 0) * 1000) / 10;
  const direction = composite >= 20 ? "BULLISH" : composite <= -20 ? "BEARISH" : "NEUTRAL";
  const side: Side | null = composite >= cfg.entryScore ? "BUY" : composite <= -cfg.entryScore ? "SELL" : null;

  const tradeAge = delta ? inp.now - delta.lastTradeTime : Infinity;
  gates.push({ name: "Data", ok: !!book && !!delta && mtf.perTf.length >= 2, detail: !book ? "No order book" : !delta ? "No recent trades" : mtf.perTf.length < 2 ? "Too few timeframes" : "Book, trades and candles loaded" });
  gates.push({ name: "Freshness", ok: tradeAge <= cfg.maxTradeAgeMs, detail: Number.isFinite(tradeAge) ? "Last trade " + Math.round(tradeAge / 1000) + "s ago" : "No trades" });
  gates.push({ name: "Spread", ok: spread !== null && spread <= cfg.maxSpreadBps, detail: spread === null ? "Unknown" : spread.toFixed(1) + " bps (max " + cfg.maxSpreadBps + ")" });
  gates.push({ name: "Score", ok: side !== null, detail: "Composite " + composite.toFixed(1) + " (entry at +/-" + cfg.entryScore + ")" });
  const sgnWant = side === "BUY" ? 1 : side === "SELL" ? -1 : 0;
  const agreeing = sgnWant ? comps.filter((c) => sgn(c.score) === sgnWant).length : 0;
  const oppImbDelta = sgnWant ? comps.some((c) => (c.key === "imbalance" || c.key === "delta") && c.score * sgnWant < -0.4) : false;
  gates.push({ name: "Agreement", ok: !!sgnWant && agreeing >= 3 && !oppImbDelta, detail: sgnWant ? agreeing + " of 5 components agree" + (oppImbDelta ? "; book or delta strongly opposes" : "") : "No direction" });
  const mtfOk = side ? mtfConfirms(mtf, side) : { ok: false, detail: "No direction" };
  gates.push({ name: "Trend", ok: mtfOk.ok, detail: mtfOk.detail });
  let plan: Plan | null = null;
  if (side && mid !== null && atrPrice) plan = buildPlan(side, mid, spread ?? 0, walls, atrPrice, cfg);
  gates.push({ name: "Plan", ok: !!plan?.valid, detail: plan ? (plan.valid ? "Reward/risk " + plan.rewardRisk.toFixed(2) : plan.reason ?? "Invalid plan") : "No plan" });

  const ok = gates.every((g) => g.ok) && side !== null;
  const abs = Math.abs(composite), grade = !ok ? "NONE" : abs >= cfg.highScore && agreeing >= 4 ? "HIGH" : abs >= cfg.confirmedScore ? "CONFIRMED" : "EARLY";
  return {
    ok, direction, composite, grade, side: ok ? side : null, confidence: ok ? Math.min(0.92, 0.5 + abs / 200) : 0, components: comps, gates, warnings,
    mid, spreadBps: spread, atr: atrPrice, imbalance: imb, walls, delta, events, mtf, plan,
  };
}
