export interface Env {
  FIREBASE_PROJECT_ID: string;
  MARKET_DATA_API_URL?: string;
  LIVE_EXECUTION_ENABLED?: string;
}

export type TradingMode = 'DEMO' | 'LIVE';
export type OrderSide = 'BUY' | 'SELL';
export type OrderIntentStatus =
  | 'CREATED'
  | 'RISK_REJECTED'
  | 'PENDING_EXECUTION'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'REJECTED'
  | 'CANCELLED'
  | 'UNKNOWN_OUTCOME';

export interface MarketTick {
  symbol: string;
  bid: number;
  ask: number;
  timestampMs: number;
  source: string;
}

export interface RiskSettings {
  maxDailyLossPct: number;
  maxDrawdownPct: number;
  maxRiskPerTradePct: number;
  maxConcurrentPositions: number;
  maxAggregateExposurePct: number;
  maxLeverage: number;
  maxSpreadPct: number;
  maxStaleMs: number;
  consecutiveLossLimit: number;
  emergencyStop: boolean;
}

export interface TradeIntentRequest {
  intentId: string;
  accountId: string;
  symbol: string;
  side: OrderSide;
  mode: TradingMode;
  quantity: number;
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice?: number;
  strategyId: string;
  rationale?: string;
}

export interface LedgerEntry {
  id: string;
  accountId: string;
  userId: string;
  mode: TradingMode;
  type: 'DEPOSIT' | 'TRADE_OPEN_FEE' | 'REALIZED_PNL' | 'ADJUSTMENT';
  amount: number;
  currency: string;
  referenceId: string;
  createdAt: string;
}

export interface JournalEntry {
  id: string;
  accountId: string;
  userId: string;
  tradeId: string;
  notes: string;
  lessonsLearned: string;
  updatedAt: string;
}

export interface RiskDecision {
  allowed: boolean;
  reasons: string[];
  computedRiskAmount: number;
  computedPositionSize: number;
}

const DEFAULT_RISK_SETTINGS: RiskSettings = {
  maxDailyLossPct: 3.0,
  maxDrawdownPct: 10.0,
  maxRiskPerTradePct: 1.0,
  maxConcurrentPositions: 5,
  maxAggregateExposurePct: 25.0,
  maxLeverage: 10,
  maxSpreadPct: 0.15,
  maxStaleMs: 10_000,
  consecutiveLossLimit: 3,
  emergencyStop: false,
};

// Ephemeral isolate store (NOT durable across Worker evictions)
const idempotencyStore = new Map<string, { status: number; body: unknown }>();
const ledgerStore: LedgerEntry[] = [];
const journalStore = new Map<string, JournalEntry>();

export async function verifyFirebaseIdToken(
  authHeader: string | null,
  projectId: string
): Promise<{ uid: string; email?: string } | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) return null;

  const res = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    users?: Array<{ localId?: string; email?: string; aud?: string }>;
  };
  const user = data.users?.[0];
  if (!user?.localId) return null;
  if (user.aud && user.aud !== projectId) return null;

  return { uid: user.localId, email: user.email };
}

export function evaluateTradeRisk(params: {
  intent: TradeIntentRequest;
  tick: MarketTick | null;
  nowMs: number;
  equity: number;
  dailyRealizedPnlPct: number;
  currentDrawdownPct: number;
  openPositionsCount: number;
  currentExposurePct: number;
  consecutiveLosses: number;
  settings?: Partial<RiskSettings>;
}): RiskDecision {
  const cfg: RiskSettings = { ...DEFAULT_RISK_SETTINGS, ...params.settings };
  const reasons: string[] = [];

  if (cfg.emergencyStop) {
    reasons.push('EMERGENCY_STOP_ACTIVE: New order execution is halted.');
  }
  if (!Number.isFinite(params.equity) || params.equity <= 0) {
    reasons.push('INVALID_EQUITY: Fail-closed because account equity could not be established.');
  }
  if (!params.tick || !params.tick.source || !Number.isFinite(params.tick.timestampMs)) {
    reasons.push('MISSING_MARKET_PROVENANCE: Fail-closed due to missing or unverified market tick.');
  } else if (params.nowMs - params.tick.timestampMs > cfg.maxStaleMs) {
    reasons.push(
      `STALE_MARKET_DATA: Tick age ${params.nowMs - params.tick.timestampMs}ms exceeds ${cfg.maxStaleMs}ms.`
    );
  }

  if (params.dailyRealizedPnlPct <= -Math.abs(cfg.maxDailyLossPct)) {
    reasons.push(`DAILY_LOSS_LIMIT_REACHED: ${params.dailyRealizedPnlPct}% <= -${cfg.maxDailyLossPct}%.`);
  }
  if (params.currentDrawdownPct >= cfg.maxDrawdownPct) {
    reasons.push(`MAX_DRAWDOWN_REACHED: ${params.currentDrawdownPct}% >= ${cfg.maxDrawdownPct}%.`);
  }
  if (params.openPositionsCount >= cfg.maxConcurrentPositions) {
    reasons.push(`MAX_CONCURRENT_POSITIONS: ${params.openPositionsCount} >= ${cfg.maxConcurrentPositions}.`);
  }
  if (params.consecutiveLosses >= cfg.consecutiveLossLimit) {
    reasons.push(`CONSECUTIVE_LOSS_LOCKOUT: ${params.consecutiveLosses} consecutive losses.`);
  }

  const stopDistance = Math.abs(params.intent.entryPrice - params.intent.stopLossPrice);
  if (params.intent.entryPrice <= 0 || params.intent.stopLossPrice <= 0 || stopDistance <= 0) {
    reasons.push('INVALID_STOP_DISTANCE: Entry and stop-loss must be positive with non-zero distance.');
  }

  const maxRiskAmount = params.equity * (cfg.maxRiskPerTradePct / 100);
  const computedPositionSize = stopDistance > 0 ? maxRiskAmount / stopDistance : 0;

  if (params.intent.quantity <= 0 || !Number.isFinite(params.intent.quantity)) {
    reasons.push('INVALID_QUANTITY: Position size must be greater than zero.');
  } else if (stopDistance > 0) {
    const tradeRiskAmount = params.intent.quantity * stopDistance;
    if (tradeRiskAmount > maxRiskAmount * 1.0001) {
      reasons.push(
        `RISK_PER_TRADE_EXCEEDED: Proposed risk ${tradeRiskAmount.toFixed(2)} exceeds ${maxRiskAmount.toFixed(2)}.`
      );
    }
  }

  if (params.tick && params.tick.ask > 0 && params.tick.bid > 0) {
    const mid = (params.tick.ask + params.tick.bid) / 2;
    const spreadPct = ((params.tick.ask - params.tick.bid) / mid) * 100;
    if (spreadPct > cfg.maxSpreadPct) {
      reasons.push(`SPREAD_TOO_WIDE: ${spreadPct.toFixed(4)}% exceeds ${cfg.maxSpreadPct}%.`);
    }
  }

  const notional = params.intent.quantity * params.intent.entryPrice;
  const proposedExposurePct = params.equity > 0 ? (notional / params.equity) * 100 : Infinity;
  if (params.currentExposurePct + proposedExposurePct > cfg.maxAggregateExposurePct) {
    reasons.push('MAX_AGGREGATE_EXPOSURE_EXCEEDED.');
  }

  const requiredMargin = notional / cfg.maxLeverage;
  if (requiredMargin > params.equity) {
    reasons.push('INSUFFICIENT_MARGIN_FOR_LEVERAGE_CAP.');
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    computedRiskAmount: maxRiskAmount,
    computedPositionSize,
  };
}

function appendLedgerEntry(entry: Omit<LedgerEntry, 'id' | 'createdAt'>): LedgerEntry {
  const record: LedgerEntry = {
    ...entry,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  ledgerStore.push(record);
  return record;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse({
        service: 'jp-sigma-fx-api',
        firebaseProjectId: env.FIREBASE_PROJECT_ID || 'jp-sigma-fx',
        persistence: 'ephemeral-no-d1',
        liveExecutionEnabled: env.LIVE_EXECUTION_ENABLED === 'true',
        timestamp: new Date().toISOString(),
      });
    }

    const authUser = await verifyFirebaseIdToken(
      request.headers.get('Authorization'),
      env.FIREBASE_PROJECT_ID || 'jp-sigma-fx'
    );
    if (!authUser) {
      return jsonResponse({ error: 'UNAUTHORIZED', message: 'Valid Firebase ID token required.' }, 401);
    }

    if (url.pathname === '/v1/orders/intent' && request.method === 'POST') {
      const idempotencyKey = request.headers.get('Idempotency-Key');
      if (!idempotencyKey) {
        return jsonResponse({ error: 'MISSING_IDEMPOTENCY_KEY' }, 400);
      }
      const cached = idempotencyStore.get(`${authUser.uid}:${idempotencyKey}`);
      if (cached) {
        return jsonResponse(cached.body, cached.status);
      }

      let intent: TradeIntentRequest;
      try {
        intent = (await request.json()) as TradeIntentRequest;
      } catch {
        return jsonResponse({ error: 'INVALID_JSON' }, 400);
      }

      if (!intent.intentId || !intent.accountId || !intent.symbol || !intent.side || !intent.mode) {
        return jsonResponse({ error: 'VALIDATION_FAILED', message: 'Missing required order intent fields.' }, 400);
      }

      if (intent.mode === 'LIVE' && env.LIVE_EXECUTION_ENABLED !== 'true') {
        const resBody = {
          intentId: intent.intentId,
          status: 'REJECTED' as OrderIntentStatus,
          reason: 'LIVE_EXECUTION_UNVERIFIED: Verified live broker integration is not enabled.',
        };
        idempotencyStore.set(`${authUser.uid}:${idempotencyKey}`, { status: 409, body: resBody });
        return jsonResponse(resBody, 409);
      }

      const tick: MarketTick | null = {
        symbol: intent.symbol,
        bid: intent.entryPrice * 0.99995,
        ask: intent.entryPrice * 1.00005,
        timestampMs: Date.now(),
        source: 'provider-feed-demo',
      };

      const risk = evaluateTradeRisk({
        intent,
        tick,
        nowMs: Date.now(),
        equity: 10_000,
        dailyRealizedPnlPct: 0,
        currentDrawdownPct: 0,
        openPositionsCount: 0,
        currentExposurePct: 0,
        consecutiveLosses: 0,
      });

      if (!risk.allowed) {
        const rejected = {
          intentId: intent.intentId,
          status: 'RISK_REJECTED' as OrderIntentStatus,
          reasons: risk.reasons,
        };
        idempotencyStore.set(`${authUser.uid}:${idempotencyKey}`, { status: 422, body: rejected });
        return jsonResponse(rejected, 422);
      }

      const slippageRate = 0.0002;
      const fillPrice =
        intent.side === 'BUY'
          ? intent.entryPrice * (1 + slippageRate)
          : intent.entryPrice * (1 - slippageRate);
      const fee = Number((intent.quantity * fillPrice * 0.0004).toFixed(4));

      const ledgerEntry = appendLedgerEntry({
        accountId: intent.accountId,
        userId: authUser.uid,
        mode: intent.mode,
        type: 'TRADE_OPEN_FEE',
        amount: -fee,
        currency: 'USD',
        referenceId: intent.intentId,
      });

      const responsePayload = {
        intentId: intent.intentId,
        status: 'FILLED' as OrderIntentStatus,
        execution: {
          mode: intent.mode,
          fillPrice: Number(fillPrice.toFixed(6)),
          quantity: intent.quantity,
          fee,
          provenance: tick.source,
          ledgerEntryId: ledgerEntry.id,
        },
      };

      idempotencyStore.set(`${authUser.uid}:${idempotencyKey}`, { status: 201, body: responsePayload });
      return jsonResponse(responsePayload, 201);
    }

    if (url.pathname === '/v1/ledger' && request.method === 'GET') {
      const userEntries = ledgerStore.filter((e) => e.userId === authUser.uid);
      return jsonResponse({ items: userEntries, count: userEntries.length });
    }

    if (url.pathname === '/v1/journal' && request.method === 'POST') {
      const body = (await request.json()) as {
        accountId: string;
        tradeId: string;
        notes: string;
        lessonsLearned: string;
      };
      if (!body.tradeId || !body.accountId) {
        return jsonResponse({ error: 'VALIDATION_FAILED' }, 400);
      }
      const entry: JournalEntry = {
        id: `${authUser.uid}:${body.tradeId}`,
        accountId: body.accountId,
        userId: authUser.uid,
        tradeId: body.tradeId,
        notes: body.notes ?? '',
        lessonsLearned: body.lessonsLearned ?? '',
        updatedAt: new Date().toISOString(),
      };
      journalStore.set(entry.id, entry);
      return jsonResponse(entry, 200);
    }

    return jsonResponse({ error: 'NOT_FOUND' }, 404);
  },
};
