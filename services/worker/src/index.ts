import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { previewDemoOrder, closeDemoPosition, DemoOrderError, parseScaled, submitDemoOrder } from "./demo.js";
import { MarketFeedCoordinator, DEFAULT_PERPETUAL_SYMBOLS } from "./market-feed.js";
import { syncInstrumentCatalog } from "./market-instruments.js";
import { analyzeWithLlm, configuredProviders, type LlmEnv, type LlmInput, type LlmTask } from "./llm.js";
import { DataProviderError, fetchProviderData, getDataProviderStatus, type DataEnv } from "./data-connectors.js";
import { exchangeCredentialsConfigured, exchangeEnvironment, isLiveOwner, LiveExchangeError, verifyExchangeAccount, type ExchangeVenue, type LiveExchangeEnv } from "./live-exchange.js";
import { validateTestnetAuthorization } from "./live-authorization.js";
import { calculatePositionSize, adaptiveRiskBps, rewardRiskRatio } from "./advanced-risk.js";
import { validateOrderPrecision } from "./testnet-contracts.js";
import { makeClientOrderId } from "./testnet-execution.js";
import { isExecutionSymbol, validateTestnetExecutionGate } from "./testnet-execution.js";
import { loadTestnetContractRules } from "./testnet-contracts.js";
import { runDemoAgentCycle, sizeAgentOrder } from "./agents.js";
import { analyzeLive } from "./orderflow-data.js";
import { BACKTEST_STRATEGIES, MIN_BARS, runBacktest, type BacktestStrategy } from "./backtest.js";
import { BITGET_GRANULARITY, fetchCandleHistory } from "./candle-history.js";
import { buildPerformance } from "./analytics.js";
import { validateLevels } from "./position-levels.js";
import { enforceDemoExits } from "./exits.js";
import { tagsFromColumn, tagsToColumn, validateJournal } from "./journal.js";
import { describeKeys, encryptionConfigured, findDef, listRows, removeValue, saveValue, validateValue, withStoredSecrets, type SecretStoreEnv } from "./secret-store.js";
export { MarketFeedCoordinator };

const ALLOWED_VENUES = new Set(["BINANCE", "BITGET"]);

interface Env extends LlmEnv, DataEnv, LiveExchangeEnv, SecretStoreEnv {
  DB: D1Database;
  FIREBASE_PROJECT_ID: string;
  MARKET_FEED: DurableObjectNamespace;
}

interface Principal {
  uid: string;
  email?: string;
  claims: JWTPayload;
}

const STRATEGIES = ["trend", "momentum", "volatility", "smc", "fvg", "order-flow", "vwap", "reversal", "scalping"] as const;
const IMPLEMENTED = new Set(["trend", "momentum", "volatility", "scalping", "order-flow"]);
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const MONEY_SCALE_LOCAL = 10_000_000_000n;
function formatScaledPrice(value:number):string {
  const scaled=BigInt(value),whole=scaled/MONEY_SCALE_LOCAL;
  const fraction=(scaled%MONEY_SCALE_LOCAL).toString().padStart(10,"0").replace(/0+$/,"");
  return fraction?whole.toString()+"."+fraction:whole.toString();
}
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);

async function authenticate(request: Request, env: Env): Promise<Principal | Response> {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!projectId) return json({ error: "server_auth_not_configured" }, 503);

  try {
    const { payload } = await jwtVerify(header.slice(7), FIREBASE_JWKS, {
      algorithms: ["RS256"],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      clockTolerance: 5,
    });
    const uid = typeof payload.sub === "string" ? payload.sub : "";
    if (!uid || uid.length > 128 || typeof payload.iat !== "number" ||
        typeof payload.auth_time !== "number" || payload.auth_time > Date.now() / 1000 + 60) {
      return json({ error: "invalid_token" }, 401);
    }
    return {
      uid,
      ...(typeof payload.email === "string" ? { email: payload.email } : {}),
      claims: payload,
    };
  } catch {
    return json({ error: "invalid_token" }, 401);
  }
}

async function ensureAccount(db: D1Database, principal: Principal) {
  const statements = [
    db.prepare("INSERT INTO app_users(uid,email) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET email=COALESCE(excluded.email,app_users.email)")
      .bind(principal.uid, principal.email ?? null),
    db.prepare("INSERT OR IGNORE INTO account_state(uid) VALUES(?)").bind(principal.uid),
    db.prepare("UPDATE account_state SET daily_realized_pnl_i=0,daily_pnl_date=date('now') WHERE uid=? AND daily_pnl_date<date('now')").bind(principal.uid),
    db.prepare("INSERT OR IGNORE INTO global_controls(uid) VALUES(?)").bind(principal.uid),
    db.prepare("INSERT OR IGNORE INTO risk_limits(uid) VALUES(?)").bind(principal.uid),
    ...STRATEGIES.map((id) => db.prepare("INSERT OR IGNORE INTO strategy_controls(uid,strategy_id) VALUES(?,?)").bind(principal.uid, id)),
  ];
  await db.batch(statements);
}

async function getControls(db: D1Database, uid: string) {
  const [global, strategies, account, risk] = await Promise.all([
    db.prepare("SELECT enabled,emergency_stop,reason,version,updated_at FROM global_controls WHERE uid=?").bind(uid).first(),
    db.prepare("SELECT strategy_id,enabled FROM strategy_controls WHERE uid=? ORDER BY strategy_id").bind(uid).all(),
    db.prepare("SELECT mode,demo_balance_i,demo_equity_i,daily_realized_pnl_i,peak_equity_i,demo_starting_equity_i FROM account_state WHERE uid=?").bind(uid).first(),
    db.prepare("SELECT max_daily_loss_bps,max_drawdown_bps,max_open_positions,max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first(),
  ]);
  return {
    global,
    strategies: strategies.results.map((row) => ({
      ...row,
      implemented: IMPLEMENTED.has(String(row.strategy_id)),
    })),
    account,
    risk,
    monetaryScale: 10_000_000_000,
    note: "Monetary values are integer-scaled; divide by monetaryScale for display. Live account verification is read-only; live orders are not enabled in this release.",
  };
}

async function handleAuthenticated(request: Request, env: Env, principal: Principal, rawEnv: Env = env): Promise<Response> {
  const url = new URL(request.url);
  const uid = principal.uid;

  await ensureAccount(env.DB, principal);

  if (url.pathname === "/v1/me" && request.method === "GET") {
    return json({ uid, email: principal.email ?? null, mode: "DEMO" });
  }

  if (url.pathname === "/v1/admin/keys" || url.pathname.startsWith("/v1/admin/keys/")) {
    // Owner-only. Values are write-only: they are never returned, logged, or written to the audit trail.
    const owner = isLiveOwner(rawEnv, uid);
    if (!owner) return request.method === "GET" ? json({ ownerAllowed: false }) : json({ error: "owner_required" }, 403);
    if (url.pathname === "/v1/admin/keys" && request.method === "GET") {
      return json({ ownerAllowed: true, encryptionConfigured: encryptionConfigured(rawEnv), keys: describeKeys(rawEnv as unknown as Record<string, unknown>, await listRows(env.DB).catch(() => [])) });
    }
    if (request.method !== "PUT" && request.method !== "DELETE") return json({ error: "method_not_allowed" }, 405);
    const fresh = Math.floor(Date.now() / 1000) - Number(principal.claims.auth_time ?? 0);
    if (!(fresh >= -60 && fresh <= 600)) return json({ error: "fresh_sign_in_required", reason: "Sign out and sign in again, then retry within 10 minutes." }, 403);
    if (request.method === "PUT" && url.pathname === "/v1/admin/keys") {
      let body: { name?: unknown; value?: unknown };
      try { body = await request.json() as typeof body; } catch { return json({ error: "invalid_json" }, 400); }
      const def = findDef(body.name);
      if (!def) return json({ error: "unknown_key" }, 400);
      const checked = validateValue(def, body.value);
      if (!checked.ok) return json({ error: "invalid_value", reason: checked.reason }, 400);
      if (def.kind === "secret" && !encryptionConfigured(rawEnv)) return json({ error: "encryption_not_configured", reason: "Set the SECRETS_ENCRYPTION_KEY Worker secret (32+ characters) before saving API keys." }, 503);
      await saveValue(env.DB, rawEnv, def, checked.value, uid);
      await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)").bind(uid, uid, "APP_KEY_SET", JSON.stringify({ name: def.name })).run();
      return json({ saved: true, name: def.name });
    }
    const match = /^\/v1\/admin\/keys\/([A-Z0-9_]+)$/.exec(url.pathname);
    if (request.method === "DELETE" && match) {
      const def = findDef(match[1]);
      if (!def) return json({ error: "unknown_key" }, 400);
      await removeValue(env.DB, def.name);
      await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)").bind(uid, uid, "APP_KEY_REMOVED", JSON.stringify({ name: def.name })).run();
      return json({ removed: true, name: def.name });
    }
    return json({ error: "not_found" }, 404);
  }

  if (url.pathname === "/v1/account/demo-settings" && request.method === "POST") {
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: "invalid_json" }, 400); }
    try {
      const startingEquityI = parseScaled(body.startingEquity, "startingEquity");
      if (startingEquityI < 10_000_000_000 || startingEquityI > 10_000_000_000_000_000) return json({ error: "starting_equity_out_of_range", minimum: "1", maximum: "1000000" }, 422);
      const account = await env.DB.prepare("SELECT mode FROM account_state WHERE uid=?").bind(uid).first<{mode:string}>();
      if (!account || account.mode !== "DEMO") return json({ error: "DEMO_ACCOUNT_ONLY", reason: "Only simulated demo equity can be changed. Broker equity is read-only." }, 403);
      const updated = await env.DB.prepare("UPDATE account_state SET demo_starting_equity_i=?,demo_balance_i=?,demo_equity_i=?,peak_equity_i=?,daily_realized_pnl_i=0,daily_pnl_date=date('now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND mode='DEMO' AND NOT EXISTS(SELECT 1 FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN') RETURNING demo_starting_equity_i,demo_balance_i,demo_equity_i,peak_equity_i").bind(startingEquityI,startingEquityI,startingEquityI,startingEquityI,uid,uid).first<Record<string,number>>();
      if (!updated) return json({ error: "OPEN_POSITIONS_EXIST_OR_ACCOUNT_CHANGED", reason: "Close all demo positions before changing starting equity, then refresh and retry." }, 409);
      await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)").bind(uid,uid,"DEMO_STARTING_EQUITY_CHANGED",JSON.stringify({startingEquityI})).run();
      return json({ saved: true, account: updated, monetaryScale: 10_000_000_000 });
    } catch (error) {
      if (error instanceof DemoOrderError) return json({ error: error.code, reason: error.message }, error.status);
      throw error;
    }
  }

  if (url.pathname === "/v1/controls" && request.method === "GET") {
    return json(await getControls(env.DB, uid));
  }

  if (url.pathname === "/v1/agents/cycle" && request.method === "POST") {
    const result = await runDemoAgentCycle(env.DB, uid);
    return json(result, result.status === "blocked" ? 423 : 200);
  }

  if (url.pathname === "/v1/live/execution/readiness" && request.method === "GET") {
    if (!isLiveOwner(env, uid)) return json({ ready: false, error: "live_owner_not_authorized" }, 403);
    const venueValue = (url.searchParams.get("venue") ?? "").toUpperCase();
    const symbol = (url.searchParams.get("symbol") ?? "").toUpperCase();
    if (venueValue !== "BINANCE" && venueValue !== "BITGET") return json({ ready: false, error: "unsupported_exchange" }, 400);
    if (!isExecutionSymbol(symbol)) return json({ ready: false, error: "unsupported_symbol", supported: ["XAUTUSDT", "BTCUSDT", "SOPHUSDT"] }, 400);
    const venue = venueValue as ExchangeVenue;
    const [connection, authorization, controls, account, tick] = await Promise.all([
      env.DB.prepare("SELECT connected,environment FROM live_exchange_connections WHERE uid=? AND venue=?").bind(uid, venue).first<{ connected: number; environment: string }>(),
      env.DB.prepare("SELECT authorized,environment,expires_at,revoked_at FROM live_trading_authorizations WHERE uid=? AND venue=?").bind(uid, venue).first<{ authorized: number; environment: string; expires_at: string | null; revoked_at: string | null }>(),
      env.DB.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ enabled: number; emergency_stop: number }>(),
      env.DB.prepare("SELECT mode FROM account_state WHERE uid=?").bind(uid).first<{ mode: string }>(),
      env.DB.prepare("SELECT event_time FROM market_ticks WHERE provider=? AND symbol=? ORDER BY event_time DESC,id DESC LIMIT 1").bind(venue, symbol).first<{ event_time: string }>(),
    ]);
    const gate = validateTestnetExecutionGate({
      ownerAllowed: isLiveOwner(env, uid),
      environment: exchangeEnvironment(env),
      venue,
      credentialsConfigured: exchangeCredentialsConfigured(env, venue),
      exchangeConnected: connection?.connected === 1 && connection.environment === "TESTNET",
      authorization: authorization ? {
        authorized: authorization.authorized === 1,
        environment: authorization.environment,
        expiresAt: authorization.expires_at,
        revokedAt: authorization.revoked_at,
      } : null,
      tradingEnabled: controls?.enabled === 1,
      emergencyStop: controls?.emergency_stop === 1,
      accountMode: account?.mode ?? "UNKNOWN",
      nowMs: Date.now(),
    });
    const tickMs = tick ? Date.parse(tick.event_time) : NaN;
    const marketDataFresh = Number.isFinite(tickMs) && Date.now() >= tickMs && Date.now() - tickMs <= 45_000;
    let contractMetadata: Awaited<ReturnType<typeof loadTestnetContractRules>> | null = null;
    let contractMetadataError: string | null = null;
    try {
      contractMetadata = await loadTestnetContractRules(venue, symbol);
    } catch (error) {
      contractMetadataError = error instanceof Error ? error.message : "CONTRACT_METADATA_UNAVAILABLE";
    }
    const contractTradable = contractMetadata?.trading === true;
    const ready = gate.allowed && marketDataFresh && contractTradable;
    return json({
      ready,
      venue,
      symbol,
      environment: exchangeEnvironment(env),
      gate,
      marketData: { fresh: marketDataFresh, ageMs: Number.isFinite(tickMs) ? Date.now() - tickMs : null },
      contract: contractMetadata ? {
        trading: contractMetadata.trading,
        quantityStep: contractMetadata.quantityStep,
        minimumQuantity: contractMetadata.minimumQuantity,
        maximumQuantity: contractMetadata.maximumQuantity,
        priceTick: contractMetadata.priceTick,
        minimumNotional: contractMetadata.minimumNotional,
      } : null,
      contractMetadataError,
      executionAdapterStage: "CONTRACT_VALIDATION_ONLY",
      ordersEnabled: false,
      note: ready
        ? "Preflight and exchange contract metadata checks pass. Order submission is not implemented; no orders were sent."
        : contractMetadataError
          ? "Exchange contract metadata could not be verified. No orders were sent."
          : !contractTradable
            ? "The exchange contract is not currently tradable. No orders were sent."
            : !marketDataFresh
              ? "Fresh exchange market data is required. No orders were sent."
              : !gate.allowed ? gate.reason : "Preflight did not pass.",
    });
  }


  if (url.pathname === "/v1/live/execution/prepare" && request.method === "POST") {
    if (!isLiveOwner(env, uid)) return json({ error: "live_owner_not_authorized" }, 403);
    if (exchangeEnvironment(env) !== "TESTNET") return json({ error: "PRODUCTION_LOCKED" }, 423);
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; }
    catch { return json({ error: "invalid_json" }, 400); }
    const venueValue = typeof body.venue === "string" ? body.venue.toUpperCase() : "";
    const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
    const side = body.side === "BUY" || body.side === "SELL" ? body.side : null;
    const clientOrderId = typeof body.clientOrderId === "string" ? body.clientOrderId : "";
    if ((venueValue !== "BINANCE" && venueValue !== "BITGET") ||
        !isExecutionSymbol(symbol) || !side ||
        !/^[A-Za-z0-9_-]{8,36}$/.test(clientOrderId)) {
      return json({ error: "invalid_testnet_intent" }, 400);
    }
    const venue = venueValue as ExchangeVenue;
    const [connection, authorization, controls, accountState, limits, tick, activeIntent, existingIntent] = await Promise.all([
      env.DB.prepare("SELECT connected,environment FROM live_exchange_connections WHERE uid=? AND venue=?").bind(uid,venue).first<{connected:number;environment:string}>(),
      env.DB.prepare("SELECT authorized,environment,expires_at,revoked_at FROM live_trading_authorizations WHERE uid=? AND venue=?").bind(uid,venue).first<{authorized:number;environment:string;expires_at:string|null;revoked_at:string|null}>(),
      env.DB.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{enabled:number;emergency_stop:number}>(),
      env.DB.prepare("SELECT mode FROM account_state WHERE uid=?").bind(uid).first<{mode:string}>(),
      env.DB.prepare("SELECT max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first<{max_risk_per_trade_bps:number;max_notional_exposure_bps:number}>(),
      env.DB.prepare("SELECT price_i,event_time FROM market_ticks WHERE provider=? AND symbol=? ORDER BY event_time DESC,id DESC LIMIT 1").bind(venue,symbol).first<{price_i:number;event_time:string}>(),
      env.DB.prepare("SELECT id,state,client_order_id,venue,symbol,side,stop_price,take_profit FROM testnet_execution_intents WHERE uid=? AND state IN ('CREATED','SUBMITTING','SUBMITTED','PROTECTED','UNKNOWN') AND (state<>'CREATED' OR preflight_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) LIMIT 1").bind(uid).first<{id:string;state:string;client_order_id:string;venue:string;symbol:string;side:string;stop_price:string;take_profit:string|null}>(),
      env.DB.prepare("SELECT * FROM testnet_execution_intents WHERE uid=? AND venue=? AND client_order_id=?").bind(uid,venue,clientOrderId).first<Record<string,unknown>>(),
    ]);
    const gate = validateTestnetExecutionGate({
      ownerAllowed:isLiveOwner(env,uid), environment:exchangeEnvironment(env), venue,
      credentialsConfigured:exchangeCredentialsConfigured(env,venue),
      exchangeConnected:connection?.connected===1 && connection.environment==="TESTNET",
      authorization:authorization?{authorized:authorization.authorized===1,environment:authorization.environment,expiresAt:authorization.expires_at,revokedAt:authorization.revoked_at}:null,
      tradingEnabled:controls?.enabled===1, emergencyStop:controls?.emergency_stop===1,
      accountMode:accountState?.mode??"UNKNOWN", nowMs:Date.now(),
    });
    if (!gate.allowed) return json({error:gate.code,reason:gate.reason},403);
    if (!limits || !tick) return json({error:!tick?"NO_MARKET_DATA":"RISK_LIMITS_UNAVAILABLE"},422);
    const tickMs=Date.parse(tick.event_time);
    if (!Number.isFinite(tickMs) || Date.now()<tickMs || Date.now()-tickMs>45_000) return json({error:"STALE_MARKET_DATA"},422);
    if (existingIntent) {
      const same=existingIntent.symbol===symbol && existingIntent.side===side &&
        existingIntent.stop_price===String(body.stopPrice) && existingIntent.take_profit===String(body.takeProfitPrice);
      return same
        ? json({intent:existingIntent,idempotent:true,ordersEnabled:false})
        : json({error:"CLIENT_ORDER_ID_REUSED",reason:"Use a new clientOrderId when any order parameter changes."},409);
    }
    if (activeIntent) return json({error:"ACTIVE_OR_UNRESOLVED_TESTNET_INTENT",intentId:activeIntent.id,state:activeIntent.state,
      reason:"Only one testnet position/intent may be active. Reconcile or close the existing position before preparing another."},409);
    let stopPriceI:number,takeProfitI:number;
    try {
      stopPriceI=parseScaled(body.stopPrice,"stopPrice");
      takeProfitI=parseScaled(body.takeProfitPrice,"takeProfitPrice");
    } catch(error) {
      return json({error:"INVALID_PROTECTION_PRICE",reason:error instanceof Error?error.message:"Invalid protection price"},400);
    }
    const referencePriceI=tick.price_i;
    const rr=rewardRiskRatio(referencePriceI,stopPriceI,takeProfitI,side);
    if (rr===null || rr<1.25) return json({error:"REWARD_RISK_TOO_LOW",minimumRewardRisk:1.25},422);
    let rules;
    try { rules=await loadTestnetContractRules(venue,symbol); }
    catch { return json({error:"CONTRACT_METADATA_UNAVAILABLE"},503); }
    const stopPrice=formatScaledPrice(stopPriceI), takeProfitPrice=formatScaledPrice(takeProfitI);
    const referencePrice=formatScaledPrice(referencePriceI);
    const riskBps=adaptiveRiskBps({configuredRiskBps:limits.max_risk_per_trade_bps,hardMaxRiskBps:10,drawdownBps:0,consecutiveLosses:0});
    if (riskBps<=0) return json({error:"RISK_BUDGET_ZERO"},422);
    let exchangeAccount:Record<string,unknown>;
    let equityI:number;
    try {
      exchangeAccount=await verifyExchangeAccount(env,venue);
      equityI=parseScaled(exchangeAccount.walletBalance,"testnetWalletBalance");
    } catch(error) {
      return json({error:error instanceof LiveExchangeError?error.code:"TESTNET_EQUITY_UNAVAILABLE"},502);
    }
    const sizing=calculatePositionSize({
      equityI,entryPriceI:referencePriceI,stopPriceI,requestedRiskBps:riskBps,hardMaxRiskBps:10,
      maxNotionalBps:Math.min(limits.max_notional_exposure_bps,10_000),currentExposureI:0,
      quantityStep:rules.quantityStep,minimumQuantity:rules.minimumQuantity,maximumQuantity:rules.maximumQuantity,
    });
    if (!sizing.approved) return json({error:sizing.code,reason:sizing.reason},422);
    const precision=validateOrderPrecision(rules,{quantity:sizing.quantity,referencePrice,stopPrice,takeProfitPrice});
    if (!precision.valid) return json({error:precision.code,field:precision.field,reason:precision.reason},422);
    const exchangeClientOrderId=makeClientOrderId(uid,venue,clientOrderId);
    const intentId=crypto.randomUUID();
    const expiresAt=new Date(Date.now()+5*60_000).toISOString();
    const riskSnapshot={riskBps,hardMaxRiskBps:10,equityI,riskBudgetI:sizing.riskBudgetI,
      estimatedRiskI:sizing.estimatedRiskI,notionalI:sizing.notionalI,rewardRiskRatio:rr,
      quantityStep:rules.quantityStep,minimumQuantity:rules.minimumQuantity,maximumQuantity:rules.maximumQuantity,
      maxNotionalBps:Math.min(limits.max_notional_exposure_bps,10_000),equitySource:"EXCHANGE_TESTNET_WALLET_BALANCE"};
    const inserted=await env.DB.prepare(
      "INSERT OR IGNORE INTO testnet_execution_intents(id,uid,venue,environment,client_order_id,exchange_client_order_id,symbol,side,quantity,stop_price,take_profit,state,reference_price,risk_json,preflight_expires_at) VALUES(?,?,?,'TESTNET',?,?,?,?,?,?,?,'CREATED',?,?,?)",
    ).bind(intentId,uid,venue,clientOrderId,exchangeClientOrderId,symbol,side,sizing.quantity,stopPrice,takeProfitPrice,
      referencePrice,JSON.stringify(riskSnapshot),expiresAt).run();
    const intent=await env.DB.prepare("SELECT * FROM testnet_execution_intents WHERE uid=? AND venue=? AND client_order_id=?")
      .bind(uid,venue,clientOrderId).first<Record<string,unknown>>();
    if (!intent) return json({error:"INTENT_PERSISTENCE_FAILED"},503);
    if ((inserted.meta?.changes ?? 0)===0) {
      const same=intent.symbol===symbol && intent.side===side && intent.stop_price===stopPrice && intent.take_profit===takeProfitPrice;
      return same?json({intent,idempotent:true,ordersEnabled:false}):json({error:"CLIENT_ORDER_ID_REUSED"},409);
    }
    await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)")
      .bind(uid,uid,"TESTNET_INTENT_PREPARED",JSON.stringify({intentId,venue,symbol,side,clientOrderId,quantity:sizing.quantity,riskBps,expiresAt})).run();
    return json({intent,risk:riskSnapshot,preflightExpiresAt:expiresAt,ordersEnabled:false,executionApproved:false,
      exposureAssumption:"ZERO — this is a sizing preview, not a verified account exposure snapshot.",
      note:"Prepared and durably recorded only. No exchange order was submitted. External open-position reconciliation, actual portfolio exposure calculation and a separate final submission gate are required before any testnet order."},201);
  }

  if (url.pathname === "/v1/live/execution/intents" && request.method === "GET") {
    if (!isLiveOwner(env,uid)) return json({error:"live_owner_not_authorized"},403);
    const rows=await env.DB.prepare("SELECT id,venue,symbol,side,quantity,stop_price,take_profit,state,exchange_order_id,error_code,created_at,updated_at,preflight_expires_at FROM testnet_execution_intents WHERE uid=? ORDER BY created_at DESC LIMIT 50")
      .bind(uid).all();
    return json({intents:rows.results,ordersEnabled:false});
  }

  if (url.pathname === "/v1/live/status" && request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT venue,environment,connected,last_verified_at,last_error_code,updated_at FROM live_exchange_connections WHERE uid=? ORDER BY venue",
    ).bind(uid).all<Record<string, unknown>>();
    const authorizations = await env.DB.prepare(
      "SELECT venue,environment,authorized,expires_at,revoked_at FROM live_trading_authorizations WHERE uid=?",
    ).bind(uid).all<Record<string, unknown>>();
    const authorizationByVenue = new Map(authorizations.results.map((row) => [String(row.venue), row]));
    const byVenue = new Map(rows.results.map((row) => [String(row.venue), row]));
    const ownerAllowed = isLiveOwner(env, uid);
    const environment = exchangeEnvironment(env);
    return json({
      activeMode: "DEMO",
      demoAvailable: true,
      liveAvailable: false,
      liveOrderExecutionEnabled: false,
      executionAdapterStage: "FOUNDATION_ONLY",
      ownerAllowed,
      environment,
      exchanges: (["BINANCE", "BITGET"] as const).map((venue) => ({
        venue,
        credentialsConfigured: ownerAllowed && exchangeCredentialsConfigured(env, venue),
        connected: ownerAllowed && byVenue.get(venue)?.connected === 1 &&
          byVenue.get(venue)?.environment === environment,
        lastVerifiedAt: byVenue.get(venue)?.last_verified_at ?? null,
        lastErrorCode: byVenue.get(venue)?.last_error_code ?? null,
        testnetExecutionAuthorized: authorizationByVenue.get(venue)?.authorized === 1 &&
          authorizationByVenue.get(venue)?.environment === "TESTNET" &&
          authorizationByVenue.get(venue)?.revoked_at == null &&
          typeof authorizationByVenue.get(venue)?.expires_at === "string" &&
          Date.parse(String(authorizationByVenue.get(venue)?.expires_at)) > Date.now(),
        testnetAuthorizationExpiresAt: authorizationByVenue.get(venue)?.expires_at ?? null,
      })),
      requirements: [
        "Testnet account verification",
        "Testnet execution adapter and protective-order reconciliation",
        "Independent test coverage and production release approval",
        "Separate explicit live-trading authorization",
      ],
      note: "Demo is fully available. Testnet execution preflight is being built; no exchange order endpoint is enabled.",
    });
  }

  if (url.pathname === "/v1/live/connect" && request.method === "POST") {
    if (!isLiveOwner(env, uid)) return json({ error: "live_owner_not_authorized" }, 403);
    if (exchangeEnvironment(env) !== "TESTNET") {
      return json({ error: "PRODUCTION_CONNECTION_LOCKED", reason: "Initial exchange verification is restricted to testnet." }, 423);
    }
    let body: { venue?: unknown };
    try { body = await request.json() as typeof body; }
    catch { return json({ error: "invalid_json" }, 400); }
    const venue = typeof body.venue === "string" ? body.venue.toUpperCase() : "";
    if (venue !== "BINANCE" && venue !== "BITGET") return json({ error: "unsupported_exchange" }, 400);
    try {
      const account = await verifyExchangeAccount(env, venue as ExchangeVenue);
      await env.DB.prepare(
        "INSERT INTO live_exchange_connections(uid,venue,environment,connected,account_label,last_verified_at,last_error_code,updated_at) VALUES(?,?,?,1,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(uid,venue) DO UPDATE SET environment=excluded.environment,connected=1,account_label=excluded.account_label,last_verified_at=excluded.last_verified_at,last_error_code=NULL,updated_at=excluded.updated_at",
      ).bind(uid, venue, "TESTNET", "USDT futures account").run();
      await env.DB.prepare(
        "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)",
      ).bind(uid, uid, "LIVE_EXCHANGE_TESTNET_CONNECTED", JSON.stringify({ venue, environment: "TESTNET" })).run();
      return json({ connected: true, account, liveOrdersEnabled: false, note: "Read-only testnet account verification succeeded. This does not authorize order placement." });
    } catch (error) {
      const code = error instanceof LiveExchangeError ? error.code : "EXCHANGE_CONNECTION_FAILED";
      const status = error instanceof LiveExchangeError ? error.status : 502;
      await env.DB.prepare(
        "INSERT INTO live_exchange_connections(uid,venue,environment,connected,last_error_code,updated_at) VALUES(?,?,?,0,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(uid,venue) DO UPDATE SET connected=0,last_error_code=excluded.last_error_code,updated_at=excluded.updated_at",
      ).bind(uid, venue, "TESTNET", code).run();
      return json({ error: code, reason: error instanceof Error ? error.message : "Exchange connection failed." }, status);
    }
  }

  if (url.pathname === "/v1/live/authorize-testnet" && request.method === "POST") {
    if (!isLiveOwner(env, uid)) return json({ error: "live_owner_not_authorized" }, 403);
    let body: { venue?: unknown; confirmation?: unknown };
    try { body = await request.json() as typeof body; }
    catch { return json({ error: "invalid_json" }, 400); }
    const venue = typeof body.venue === "string" ? body.venue.toUpperCase() : "";
    if (venue !== "BINANCE" && venue !== "BITGET") return json({ error: "unsupported_exchange" }, 400);
    const connection = await env.DB.prepare(
      "SELECT connected,environment FROM live_exchange_connections WHERE uid=? AND venue=?",
    ).bind(uid, venue).first<{ connected: number; environment: string }>();
    const gate = validateTestnetAuthorization({
      ownerAllowed: isLiveOwner(env, uid),
      environment: exchangeEnvironment(env),
      exchangeConnected: connection?.connected === 1 && connection.environment === "TESTNET",
      confirmation: body.confirmation,
      authTimeSeconds: Number(principal.claims.auth_time ?? 0),
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (!gate.allowed) return json({ error: gate.code, reason: gate.reason }, gate.code === "PRODUCTION_LOCKED" ? 423 : 403);
    const expiresAt = new Date(gate.expiresAt * 1000).toISOString();
    await env.DB.prepare(
      "INSERT INTO live_trading_authorizations(uid,venue,environment,authorized,authorized_at,expires_at,revoked_at) VALUES(?,?,'TESTNET',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?,NULL) ON CONFLICT(uid,venue) DO UPDATE SET environment='TESTNET',authorized=1,authorized_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),expires_at=excluded.expires_at,revoked_at=NULL",
    ).bind(uid, venue, expiresAt).run();
    await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)",
    ).bind(uid, uid, "TESTNET_EXECUTION_AUTHORIZED", JSON.stringify({ venue, expiresAt })).run();
    return json({ authorized: true, venue, environment: "TESTNET", expiresAt, liveOrdersEnabled: false,
      note: "This short-lived authorization is for a future testnet execution adapter only. No order endpoint is enabled and no orders were sent." });
  }

  if (url.pathname === "/v1/live/revoke-testnet" && request.method === "POST") {
    if (!isLiveOwner(env, uid)) return json({ error: "live_owner_not_authorized" }, 403);
    let body: { venue?: unknown };
    try { body = await request.json() as typeof body; }
    catch { return json({ error: "invalid_json" }, 400); }
    const venue = typeof body.venue === "string" ? body.venue.toUpperCase() : "";
    if (venue !== "BINANCE" && venue !== "BITGET") return json({ error: "unsupported_exchange" }, 400);
    await env.DB.prepare(
      "UPDATE live_trading_authorizations SET authorized=0,revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND venue=? AND environment='TESTNET'",
    ).bind(uid, venue).run();
    await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)",
    ).bind(uid, uid, "TESTNET_EXECUTION_AUTHORIZATION_REVOKED", JSON.stringify({ venue })).run();
    return json({ revoked: true, venue, liveOrdersEnabled: false });
  }

  if (url.pathname === "/v1/live/disconnect" && request.method === "POST") {
    if (!isLiveOwner(env, uid)) return json({ error: "live_owner_not_authorized" }, 403);
    let body: { venue?: unknown };
    try { body = await request.json() as typeof body; }
    catch { return json({ error: "invalid_json" }, 400); }
    const venue = typeof body.venue === "string" ? body.venue.toUpperCase() : "";
    if (venue !== "BINANCE" && venue !== "BITGET") return json({ error: "unsupported_exchange" }, 400);
    await env.DB.prepare(
      "UPDATE live_exchange_connections SET connected=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND venue=?",
    ).bind(uid, venue).run();
    await env.DB.prepare(
      "UPDATE live_trading_authorizations SET authorized=0,revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND venue=?",
    ).bind(uid, venue).run();
    await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)",
    ).bind(uid, uid, "LIVE_EXCHANGE_DISCONNECTED", JSON.stringify({ venue })).run();
    return json({ disconnected: true, venue, note: "App connection disabled. Revoke or rotate exchange API keys separately at the exchange." });
  }

  if (url.pathname === "/v1/data/status" && request.method === "GET") {
    return json({
      providers: getDataProviderStatus(env),
      policy: "Read-only market intelligence. Provider credentials are server-side secrets. No provider is permitted to place, modify, or cancel orders.",
    });
  }

    if (url.pathname === "/v1/intelligence/overview" && request.method === "GET") {
    const symbol = (url.searchParams.get("symbol") ?? "BTCUSDT").toUpperCase();
    const assetMap: Record<string, { coinId: string; ticker: string; eventCoin: string }> = {
      BTCUSDT: { coinId: "bitcoin", ticker: "BTC", eventCoin: "bitcoin" },
      SOPHUSDT: { coinId: "sophon", ticker: "SOPH", eventCoin: "sophon" },
      XAUTUSDT: { coinId: "tether-gold", ticker: "XAUT", eventCoin: "tether-gold" },
    };
    const asset = assetMap[symbol];
    if (!asset) return json({ error: "unsupported_intelligence_asset", supported: Object.keys(assetMap) }, 400);

    const quota = await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM audit_events WHERE event_type='INTELLIGENCE_OVERVIEW_REQUEST' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')) < 1 AND (SELECT COUNT(*) FROM audit_events WHERE uid=? AND event_type='INTELLIGENCE_OVERVIEW_REQUEST' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')) < 10 RETURNING id",
    ).bind(uid, uid, "INTELLIGENCE_OVERVIEW_REQUEST", JSON.stringify({ symbol }), uid).first<{ id: number }>();
    if (!quota) return json({ error: "INTELLIGENCE_HOURLY_LIMIT_REACHED", limit: 1, scope: "shared_provider_budget" }, 429);

    const configured = new Set<string>(getDataProviderStatus(env).filter((provider) => provider.configured).map((provider) => provider.provider));
    const sources = [
      { provider: "COINGECKO", category: "Market valuation", resource: "price", params: new URLSearchParams({ id: asset.coinId }) },
      { provider: "COINMARKETCAP", category: "Market valuation cross-check", resource: "quote", params: new URLSearchParams({ symbol: asset.ticker }) },
      { provider: "FINNHUB", category: "Crypto news", resource: "news", params: new URLSearchParams({ category: "crypto" }) },
      { provider: "COINMARKETCAL", category: "Upcoming events", resource: "events", params: new URLSearchParams({ coins: asset.eventCoin, sortBy: "date_asc", limit: "20" }) },
      { provider: "TOKENOMIST", category: "Token unlock calendar", resource: "upcoming_unlocks", params: new URLSearchParams({ page: "0", pageSize: "20" }) },
      { provider: "FRED", category: "Macroeconomic conditions", resource: "series", params: new URLSearchParams({ series_id: "DGS10" }) },
      { provider: "ALPHAVANTAGE", category: "EUR/USD daily FX candles", resource: "fx_daily", params: new URLSearchParams({ from: "EUR", to: "USD" }) },
    ];
    const results = await Promise.all(sources.map(async (source) => {
      if (!configured.has(source.provider)) {
        return { provider: source.provider, category: source.category, status: "NOT_CONFIGURED" };
      }
      try {
        const data = await fetchProviderData(env, source.provider, source.resource, source.params);
        return { provider: source.provider, category: source.category, status: "AVAILABLE", data };
      } catch (error) {
        const code = error instanceof DataProviderError ? error.code : "UPSTREAM_FAILED";
        return { provider: source.provider, category: source.category, status: "UNAVAILABLE", reason: code };
      }
    }));
    const ticks = await env.DB.prepare(
      "SELECT provider AS venue,symbol,price_i,bid_i,ask_i,event_time FROM market_ticks WHERE symbol=? ORDER BY event_time DESC,id DESC LIMIT 2",
    ).bind(symbol).all();
    return json({
      symbol,
      generatedAt: new Date().toISOString(),
      marketTicks: ticks.results,
      sources: results,
      note: "External feeds are on-demand snapshots. Missing credentials, plan restrictions, provider outages and delayed publication can cause partial results. This intelligence does not generate or execute orders.",
    });
  }

const dataMatch = url.pathname.match(/^\/v1\/data\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/);
  if (dataMatch && request.method === "GET") {
    const provider = dataMatch[1]!.toUpperCase();
    const resource = dataMatch[2]!;
    const quota = await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM audit_events WHERE uid=? AND event_type='DATA_PROVIDER_REQUEST' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')) < 30 RETURNING id",
    ).bind(uid, uid, "DATA_PROVIDER_REQUEST", JSON.stringify({ provider, resource }), uid).first<{ id: number }>();
    if (!quota) return json({ error: "DATA_PROVIDER_HOURLY_LIMIT_REACHED", limit: 30 }, 429);
    try {
      const data = await fetchProviderData(env, provider, resource, url.searchParams);
      return json({ provider, resource, data });
    } catch (error) {
      if (error instanceof DataProviderError) return json({ error: error.code }, error.status);
      return json({ error: "DATA_PROVIDER_FAILED" }, 502);
    }
  }

  if (url.pathname === "/v1/ai/status" && request.method === "GET") {
    const usage = await env.DB.prepare(
      "SELECT COUNT(*) AS used FROM audit_events WHERE uid=? AND event_type='LLM_ANALYSIS_ATTEMPT' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')",
    ).bind(uid).first<{ used: number }>();
    const limit = Math.max(1, Math.min(50, Number.parseInt(env.LLM_DAILY_REQUEST_LIMIT ?? "5", 10) || 5));
    const providers = configuredProviders(env);
    return json({
      enabled: env.LLM_ENABLED === "true" && providers.length > 0,
      configured: providers.map(({ provider, model }) => ({ provider, model })),
      primaryProvider: env.LLM_PRIMARY_PROVIDER ?? "OPENAI",
      fallbackProviders: env.LLM_FALLBACK_PROVIDERS ?? "GEMINI,CLAUDE,GROK,OPENAI",
      dailyLimit: limit,
      used: usage?.used ?? 0,
      remaining: Math.max(0, limit - (usage?.used ?? 0)),
      note: "Analysis-only. No order execution tools are available to LLM providers.",
    });
  }

  if (url.pathname === "/v1/ai/analyze" && request.method === "POST") {
    if (env.LLM_ENABLED !== "true") return json({ error: "LLM_DISABLED" }, 503);
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; }
    catch { return json({ error: "invalid_json" }, 400); }
    const task = body.task;
    const venue = typeof body.venue === "string" ? body.venue.toUpperCase() : "";
    const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
    const question = typeof body.question === "string" ? body.question.trim().slice(0, 1200) : undefined;
    if (!["MARKET_REVIEW", "STRATEGY_REVIEW", "RISK_REVIEW"].includes(String(task)) ||
        !ALLOWED_VENUES.has(venue) || !/^[A-Z0-9]{2,40}USDT$/.test(symbol)) {
      return json({ error: "invalid_analysis_request" }, 400);
    }
    const listedInstrument = await env.DB.prepare(
      "SELECT 1 AS listed FROM market_instruments WHERE venue=? AND symbol=? AND ((venue='BINANCE' AND status='TRADING') OR (venue='BITGET' AND status='normal'))",
    ).bind(venue, symbol).first();
    if (!listedInstrument) return json({ error: "unsupported_or_inactive_instrument" }, 400);
    const usage = await env.DB.prepare(
      "SELECT COUNT(*) AS used FROM audit_events WHERE uid=? AND event_type='LLM_ANALYSIS' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')",
    ).bind(uid).first<{ used: number }>();
    const limit = Math.max(1, Math.min(50, Number.parseInt(env.LLM_DAILY_REQUEST_LIMIT ?? "5", 10) || 5));
    if ((usage?.used ?? 0) >= limit) return json({ error: "LLM_DAILY_LIMIT_REACHED", limit }, 429);
    const [tick, account, risk, controls] = await Promise.all([
      env.DB.prepare("SELECT price_i,bid_i,ask_i,event_time FROM market_ticks WHERE provider=? AND symbol=? ORDER BY event_time DESC,id DESC LIMIT 1")
        .bind(venue, symbol).first<{ price_i: number; bid_i: number | null; ask_i: number | null; event_time: string }>(),
      env.DB.prepare("SELECT mode FROM account_state WHERE uid=?").bind(uid).first<{ mode: string }>(),
      env.DB.prepare("SELECT max_daily_loss_bps,max_drawdown_bps,max_open_positions,max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first<Record<string, unknown>>(),
      env.DB.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ enabled: number; emergency_stop: number }>(),
    ]);
    if (!tick) return json({ error: "NO_MARKET_DATA" }, 422);
    const eventMs = Date.parse(tick.event_time);
    const ageMs = Date.now() - eventMs;
    if (!Number.isFinite(eventMs) || ageMs < 0 || ageMs > 45_000) return json({ error: "STALE_MARKET_DATA" }, 422);
    const attempt = await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM audit_events WHERE uid=? AND event_type='LLM_ANALYSIS_ATTEMPT' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')) < ? RETURNING id",
    ).bind(uid, uid, "LLM_ANALYSIS_ATTEMPT", JSON.stringify({ task, venue, symbol }), uid, limit)
      .first<{ id: number }>();
    if (!attempt) return json({ error: "LLM_DAILY_LIMIT_REACHED", limit }, 429);

    const formatPrice = (value: number | null) => {
      if (value === null) return null;
      const scaled = BigInt(value);
      const whole = scaled / 10_000_000_000n;
      const fraction = (scaled % 10_000_000_000n).toString().padStart(10, "0").replace(/0+$/, "");
      return fraction ? whole.toString() + "." + fraction : whole.toString();
    };
    const input: LlmInput = {
      task: task as LlmTask,
      symbol,
      venue: venue as "BINANCE" | "BITGET",
      market: { price: formatPrice(tick.price_i)!, bid: formatPrice(tick.bid_i), ask: formatPrice(tick.ask_i), eventTime: tick.event_time, ageMs },
      account: {
        mode: account?.mode ?? "DEMO",
        tradingEnabled: controls?.enabled === 1,
        emergencyStop: controls?.emergency_stop === 1,
        riskLimits: risk ?? {},
      },
      ...(question ? { question } : {}),
    };
    try {
      const result = await analyzeWithLlm(env, input);
      await env.DB.prepare(
        "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)",
      ).bind(uid, uid, "LLM_ANALYSIS", JSON.stringify({
        task, venue, symbol, provider: result.provider, model: result.model,
        fallbackUsed: result.fallbackUsed, inputTokens: result.usage?.inputTokens ?? null,
        outputTokens: result.usage?.outputTokens ?? null,
      })).run();
      return json({
        ...result,
        disclaimer: "Analysis only; not financial advice. The deterministic risk engine and emergency stop remain authoritative.",
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "LLM_PROVIDER_FAILED";
      if (code === "LLM_NOT_CONFIGURED") return json({ error: code }, 503);
      return json({ error: "LLM_PROVIDER_FAILED", reason: code === "LLM_DISABLED" ? code : "No configured provider completed the request." }, 502);
    }
  }

  if (url.pathname === "/v1/controls/global" && request.method === "PUT") {
    let body: { enabled?: unknown; reason?: unknown };
    try { body = await request.json() as typeof body; } catch { return json({ error: "invalid_json" }, 400); }
    if (typeof body.enabled !== "boolean") return json({ error: "enabled_must_be_boolean" }, 400);
    const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : "user_request";
    const statements = await env.DB.batch([
      env.DB.prepare(
        "UPDATE global_controls SET enabled=?,reason=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND (emergency_stop=0 OR ?=0) RETURNING *",
      ).bind(body.enabled ? 1 : 0, reason, uid, body.enabled ? 1 : 0),
      env.DB.prepare("UPDATE strategy_controls SET enabled=CASE WHEN ?=1 AND strategy_id IN ('trend','momentum','volatility','scalping','order-flow') THEN 1 ELSE 0 END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND EXISTS(SELECT 1 FROM global_controls WHERE uid=? AND emergency_stop=0 AND enabled=?)")
        .bind(body.enabled ? 1 : 0, uid, uid, body.enabled ? 1 : 0),
      env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM global_controls WHERE uid=? AND emergency_stop=0 AND enabled=?)")
        .bind(uid, uid, body.enabled ? "GLOBAL_ACTIVATED" : "GLOBAL_DEACTIVATED", JSON.stringify({ reason }), uid, body.enabled ? 1 : 0),
    ]);
    const result = statements[0]?.results?.[0] as Record<string, unknown> | undefined;
    if (!result) return json({ error: "EMERGENCY_STOP_ACTIVE" }, 423);
    return json({ control: result });
  }

  const strategyMatch = url.pathname.match(/^\/v1\/controls\/strategies\/([a-z0-9-]+)$/);
  if (strategyMatch && request.method === "PUT") {
    const strategyId = strategyMatch[1]!;
    if (!STRATEGIES.includes(strategyId as typeof STRATEGIES[number])) return json({ error: "UNKNOWN_STRATEGY" }, 404);
    if (!IMPLEMENTED.has(strategyId)) return json({ error: "STRATEGY_NOT_IMPLEMENTED" }, 501);
    let body: { enabled?: unknown };
    try { body = await request.json() as typeof body; } catch { return json({ error: "invalid_json" }, 400); }
    if (typeof body.enabled !== "boolean") return json({ error: "enabled_must_be_boolean" }, 400);
    const statements = await env.DB.batch([
      env.DB.prepare(
        "UPDATE strategy_controls SET enabled=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND strategy_id=? AND (?=0 OR NOT EXISTS(SELECT 1 FROM global_controls WHERE uid=? AND emergency_stop=1)) RETURNING *",
      ).bind(body.enabled ? 1 : 0, uid, strategyId, body.enabled ? 1 : 0, uid),
      env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE changes()>0")
        .bind(uid, uid, body.enabled ? "STRATEGY_ACTIVATED" : "STRATEGY_DEACTIVATED", JSON.stringify({ strategyId })),
    ]);
    const result = statements[0]?.results?.[0] as Record<string, unknown> | undefined;
    if (!result) {
      const controls = await env.DB.prepare("SELECT emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ emergency_stop: number }>();
      return controls?.emergency_stop ? json({ error: "EMERGENCY_STOP_ACTIVE" }, 423) : json({ error: "strategy_update_failed" }, 409);
    }
    return json({ strategy: result });
  }

  if (url.pathname === "/v1/controls/emergency-stop" && request.method === "POST") {
    let body: { reason?: unknown } = {};
    try { body = await request.json() as typeof body; } catch { /* empty body is allowed */ }
    const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : "emergency_stop";
    const statements = await env.DB.batch([
      env.DB.prepare(
        "UPDATE global_controls SET enabled=0,emergency_stop=1,reason=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? RETURNING *",
      ).bind(reason, uid),
      env.DB.prepare("UPDATE strategy_controls SET enabled=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=?").bind(uid),
      env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM global_controls WHERE uid=? AND emergency_stop=1 AND reason=?)")
        .bind(uid, uid, "EMERGENCY_STOP_ACTIVATED", JSON.stringify({ reason }), uid, reason),
    ]);
    const result = statements[0]?.results?.[0] as Record<string, unknown> | undefined;
    if (!result) return json({ error: "account_not_initialized" }, 409);
    return json({ control: result });
  }

  if (url.pathname === "/v1/demo/orders" && request.method === "POST") {
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; }
    catch { return json({ error: "invalid_json" }, 400); }
    if (typeof body.clientOrderId !== "string" || body.clientOrderId.length < 8 || body.clientOrderId.length > 128 ||
        typeof body.symbol !== "string" || !/^[A-Z0-9]{2,40}USDT$/.test(body.symbol.toUpperCase()) ||
        typeof body.venue !== "string" || !ALLOWED_VENUES.has(body.venue.toUpperCase()) ||
        (body.side !== "BUY" && body.side !== "SELL")) {
      return json({ error: "invalid_order_request" }, 400);
    }
    const listedInstrument = await env.DB.prepare(
      "SELECT 1 AS listed FROM market_instruments WHERE venue=? AND symbol=? AND ((venue='BINANCE' AND status='TRADING') OR (venue='BITGET' AND status='normal'))",
    ).bind(body.venue.toUpperCase(), body.symbol.toUpperCase()).first();
    if (!listedInstrument) return json({ error: "unsupported_or_inactive_instrument" }, 400);
    try {
      const quantityI = parseScaled(body.quantity, "quantity");
      const maxNotionalI = parseScaled(body.allocationUsd, "allocationUsd");
      const stopPriceI = parseScaled(body.stopPrice, "stopPrice");
      const takeProfitI = body.takeProfit === undefined || body.takeProfit === null
        ? null : parseScaled(body.takeProfit, "takeProfit");
      const venue = body.venue.toUpperCase();
      return json(await submitDemoOrder(env.DB, uid, {
        clientOrderId: body.clientOrderId,
        symbol: body.symbol.toUpperCase(),
        side: body.side,
        quantityI,
        maxNotionalI,
        stopPriceI,
        takeProfitI,
        venue,
      }));
    } catch (error) {
      if (error instanceof DemoOrderError) return json({ error: error.code, reason: error.message }, error.status);
      throw error;
    }
  }

  if (url.pathname === "/v1/demo/orders" && request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT * FROM orders WHERE uid=? AND mode='DEMO' ORDER BY created_at DESC LIMIT 100",
    ).bind(uid).all();
    return json({ orders: result.results, monetaryScale: 10_000_000_000 });
  }

  if (url.pathname === "/v1/orderflow" && request.method === "GET") {
    const venue = (url.searchParams.get("venue") ?? "").toUpperCase();
    const symbol = (url.searchParams.get("symbol") ?? "").toUpperCase();
    if ((venue !== "BINANCE" && venue !== "BITGET") || !/^[A-Z0-9]{2,40}USDT$/.test(symbol)) return json({ error: "invalid_orderflow_request" }, 400);
    const allowed = await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM audit_events WHERE uid=? AND event_type='ORDERFLOW_ANALYSIS' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')) < 300 RETURNING id",
    ).bind(uid, uid, "ORDERFLOW_ANALYSIS", JSON.stringify({ venue, symbol }), uid).first();
    if (!allowed) return json({ error: "orderflow_rate_limited", reason: "Up to 300 order-flow analyses per hour." }, 429);
    const instrument = await env.DB.prepare("SELECT status FROM market_instruments WHERE venue=? AND symbol=?").bind(venue, symbol).first<{ status: string }>();
    if (!instrument || (venue === "BINANCE" ? instrument.status !== "TRADING" : instrument.status !== "normal")) return json({ error: "instrument_not_tradable" }, 422);
    const result = await analyzeLive(venue, symbol);
    const a = result.analysis;
    let order: Record<string, unknown> | null = null, riskPreview: Record<string, unknown> | null = null;
    if (a.plan?.valid) {
      const [acct, lim, open] = await Promise.all([
        env.DB.prepare("SELECT demo_equity_i FROM account_state WHERE uid=?").bind(uid).first<{ demo_equity_i: number }>(),
        env.DB.prepare("SELECT max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first<{ max_risk_per_trade_bps: number; max_notional_exposure_bps: number }>(),
        env.DB.prepare("SELECT entry_price_i,quantity_i FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN'").bind(uid).all<{ entry_price_i: number; quantity_i: number }>(),
      ]);
      if (acct && lim) {
        const SCALE = 10_000_000_000;
        const exposureI = Number((open.results ?? []).reduce((s, p) => s + (BigInt(p.entry_price_i) * BigInt(p.quantity_i)) / 10_000_000_000n, 0n));
        const entryI = Math.round(a.plan.entry * SCALE), stopI = Math.round(a.plan.stop * SCALE), takeProfitI = Math.round(a.plan.takeProfit * SCALE);
        const quantityI = Number.isSafeInteger(entryI) && Number.isSafeInteger(stopI) && Number.isSafeInteger(takeProfitI)
          ? sizeAgentOrder(acct.demo_equity_i, lim.max_risk_per_trade_bps, lim.max_notional_exposure_bps, exposureI, entryI, stopI) : 0;
        if (quantityI) {
          order = { side: a.plan.side, quantityI, quantity: quantityI / SCALE, stopPriceI: stopI, takeProfitI, riskAmount: (Math.abs(entryI - stopI) * quantityI) / (SCALE * SCALE) };
          try {
            const pv = await previewDemoOrder(env.DB, uid, { clientOrderId: "preview-" + crypto.randomUUID(), symbol, side: a.plan.side, quantityI, stopPriceI: stopI, takeProfitI, venue });
            riskPreview = { approved: true, riskAmountI: pv.riskAmountI, feeI: pv.feeI, spreadBps: pv.spreadBps };
          } catch (error) {
            riskPreview = error instanceof DemoOrderError ? { approved: false, code: error.code, reason: error.message } : { approved: false, code: "PREVIEW_FAILED", reason: "The risk engine could not evaluate this trade" };
          }
        } else riskPreview = { approved: false, code: "SIZE_ZERO", reason: "Risk limits leave no room for this trade" };
      }
    }
    return json({ venue, symbol, fetchedAt: result.fetchedAt, errors: result.errors, analysis: a, order, riskPreview, monetaryScale: 10_000_000_000,
      note: "Order-flow analysis uses public exchange depth, trades and candles. It is decision support for the Demo account; every order still passes the full risk engine." });
  }

  if (url.pathname === "/v1/backtest" && request.method === "GET") {
    const venue = (url.searchParams.get("venue") ?? "").toUpperCase();
    const symbol = (url.searchParams.get("symbol") ?? "").toUpperCase();
    const interval = url.searchParams.get("interval") ?? "5m";
    const strategy = url.searchParams.get("strategy") ?? "";
    if ((venue !== "BINANCE" && venue !== "BITGET") || !/^[A-Z0-9]{2,40}USDT$/.test(symbol) || !["1m","5m","15m","1h","4h"].includes(interval) || !(BACKTEST_STRATEGIES as string[]).includes(strategy)) {
      return json({ error: "invalid_backtest_request" }, 400);
    }
    const num = (name: string, lo: number, hi: number, whole = false): number | undefined | null => {
      const raw = url.searchParams.get(name);
      if (raw === null || raw === "") return undefined;
      const v = Number(raw);
      return Number.isFinite(v) && v >= lo && v <= hi && (!whole || Number.isInteger(v)) ? v : null;
    };
    const emaFast = num("fast", 2, 50, true), emaSlow = num("slow", 3, 200, true), stopLossPct = num("sl", 0.1, 10), takeProfitPct = num("tp", 0.1, 20);
    if ([emaFast, emaSlow, stopLossPct, takeProfitPct].includes(null) || (emaFast !== undefined && emaSlow !== undefined && emaFast !== null && emaSlow !== null && emaFast >= emaSlow)) {
      return json({ error: "invalid_backtest_parameters", reason: "fast 2-50, slow 3-200 (slow must exceed fast), sl 0.1-10%, tp 0.1-20%." }, 400);
    }
    const allowed = await env.DB.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM audit_events WHERE uid=? AND event_type='BACKTEST_RUN' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')) < 20 RETURNING id",
    ).bind(uid, uid, "BACKTEST_RUN", JSON.stringify({ venue, symbol, interval, strategy }), uid).first();
    if (!allowed) return json({ error: "backtest_rate_limited", reason: "Up to 20 backtests per hour." }, 429);
    const instrument = await env.DB.prepare("SELECT status FROM market_instruments WHERE venue=? AND symbol=?").bind(venue, symbol).first<{ status: string }>();
    if (!instrument || (venue === "BINANCE" ? instrument.status !== "TRADING" : instrument.status !== "normal")) return json({ error: "instrument_not_tradable" }, 422);
    try {
      const bars = await fetchCandleHistory(venue, symbol, interval, 500);
      if (bars.length < MIN_BARS) return json({ error: "insufficient_history", reason: "Not enough candles to backtest.", bars: bars.length }, 422);
      return json({ venue, symbol, interval, result: runBacktest(bars, { strategy: strategy as BacktestStrategy, ...(emaFast != null ? { emaFast } : {}), ...(emaSlow != null ? { emaSlow } : {}), ...(stopLossPct != null ? { stopLossPct } : {}), ...(takeProfitPct != null ? { takeProfitPct } : {}) }), note: "Simulation on public candle history with assumed fees and slippage. Past simulated results do not predict future performance." });
    } catch (error) {
      return json({ error: "backtest_data_unavailable", reason: error instanceof Error ? error.message : "upstream_error" }, 502);
    }
  }

  if (url.pathname === "/v1/analytics/performance" && request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT client_order_id,symbol,venue,status,fee_i,realized_pnl_i,filled_at,created_at FROM orders WHERE uid=? AND mode='DEMO' ORDER BY created_at DESC LIMIT 1000",
    ).bind(uid).all<Parameters<typeof buildPerformance>[0][number]>();
    return json({ mode: "DEMO", ordersConsidered: rows.results.length, report: buildPerformance(rows.results) });
  }

  if (url.pathname === "/v1/journal" && request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT o.id,o.symbol,o.venue,o.side,o.realized_pnl_i,o.filled_at,j.notes,j.lessons,j.rating,j.tags,j.updated_at FROM orders o LEFT JOIN trade_journal j ON j.uid=o.uid AND j.order_id=o.id WHERE o.uid=? AND o.mode='DEMO' AND o.status='FILLED' AND o.client_order_id LIKE 'close-%' ORDER BY o.filled_at DESC LIMIT 30",
    ).bind(uid).all<{ id: string; symbol: string; venue: string; side: string; realized_pnl_i: number; filled_at: string | null; notes: string | null; lessons: string | null; rating: number | null; tags: string | null; updated_at: string | null }>();
    return json({
      monetaryScale: 10_000_000_000,
      entries: (rows.results ?? []).map((r) => ({ orderId: r.id, symbol: r.symbol, venue: r.venue, positionSide: r.side === "SELL" ? "BUY" : "SELL", realizedPnlI: r.realized_pnl_i, closedAt: r.filled_at,
        notes: r.notes ?? "", lessons: r.lessons ?? "", rating: r.rating, tags: tagsFromColumn(r.tags), updatedAt: r.updated_at })),
    });
  }
  const journalMatch = url.pathname.match(/^\/v1\/journal\/([0-9a-f-]{36})$/i);
  if (journalMatch && request.method === "PUT") {
    let body: unknown;
    try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
    const checked = validateJournal(body);
    if (!checked.ok) return json({ error: "invalid_journal_entry", reason: checked.reason }, 400);
    const order = await env.DB.prepare("SELECT id FROM orders WHERE id=? AND uid=? AND mode='DEMO' AND status='FILLED' AND client_order_id LIKE 'close-%'").bind(journalMatch[1], uid).first();
    if (!order) return json({ error: "trade_not_found" }, 404);
    const v = checked.value;
    await env.DB.prepare(
      "INSERT INTO trade_journal(uid,order_id,notes,lessons,rating,tags) VALUES(?,?,?,?,?,?) ON CONFLICT(uid,order_id) DO UPDATE SET notes=excluded.notes,lessons=excluded.lessons,rating=excluded.rating,tags=excluded.tags,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    ).bind(uid, journalMatch[1], v.notes, v.lessons, v.rating, tagsToColumn(v.tags)).run();
    return json({ saved: true, orderId: journalMatch[1] });
  }

  const levelsMatch = url.pathname.match(/^\/v1\/demo\/positions\/([0-9a-f-]{36})\/levels$/i);
  if (levelsMatch && request.method === "PATCH") {
    let body: { stopPrice?: unknown; takeProfitPrice?: unknown };
    try { body = await request.json() as typeof body; } catch { return json({ error: "invalid_json" }, 400); }
    try {
      const position = await env.DB.prepare("SELECT id,side,entry_price_i,stop_price_i,take_profit_i FROM positions WHERE id=? AND uid=? AND mode='DEMO' AND status='OPEN'")
        .bind(levelsMatch[1], uid).first<{ id: string; side: string; entry_price_i: number; stop_price_i: number; take_profit_i: number | null }>();
      if (!position) return json({ error: "position_not_found" }, 404);
      const stopI = body.stopPrice === undefined ? null : parseScaled(body.stopPrice, "stopPrice");
      const clearTarget = body.takeProfitPrice === null;
      const targetI = body.takeProfitPrice === undefined || clearTarget ? undefined : parseScaled(body.takeProfitPrice, "takeProfitPrice");
      if (stopI === null && targetI === undefined && !clearTarget) return json({ error: "no_changes" }, 400);
      const check = validateLevels(position, stopI, targetI);
      if (!check.ok) return json({ error: "invalid_levels", reason: check.reason }, 422);
      const newStop = stopI ?? position.stop_price_i, newTarget = clearTarget ? null : (targetI ?? position.take_profit_i);
      const done = await env.DB.prepare("UPDATE positions SET stop_price_i=?,take_profit_i=? WHERE id=? AND uid=? AND mode='DEMO' AND status='OPEN'").bind(newStop, newTarget, position.id, uid).run();
      if (!done.meta.changes) return json({ error: "position_not_found" }, 404);
      await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)").bind(uid, uid, "DEMO_POSITION_LEVELS_UPDATED", JSON.stringify({ positionId: position.id, stopPriceI: newStop, takeProfitI: newTarget })).run();
      return json({ updated: true, stop_price_i: newStop, take_profit_i: newTarget, monetaryScale: 10_000_000_000 });
    } catch (error) {
      if (error instanceof DemoOrderError) return json({ error: error.code, reason: error.message }, error.status);
      throw error;
    }
  }

  const closeMatch = url.pathname.match(/^\/v1\/demo\/positions\/([0-9a-f-]{36})\/close$/i);
  if (closeMatch && request.method === "POST") {
    try {
      return json(await closeDemoPosition(env.DB, uid, closeMatch[1]!));
    } catch (error) {
      if (error instanceof DemoOrderError) return json({ error: error.code, reason: error.message }, error.status);
      throw error;
    }
  }

  if (url.pathname === "/v1/demo/positions" && request.method === "GET") {
    await enforceDemoExits(env.DB, uid).catch(() => []);
    const result = await env.DB.prepare(
      "SELECT * FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN' ORDER BY opened_at DESC",
    ).bind(uid).all();
    return json({ positions: result.results, monetaryScale: 10_000_000_000 });
  }

  if (url.pathname === "/v1/market/instruments" && request.method === "GET") {
    const syncRows = await env.DB.prepare("SELECT venue,synced_at,instrument_count,last_error FROM market_catalog_sync ORDER BY venue").all();
    const syncByVenue = new Map(syncRows.results.map((row) => [String(row.venue), row]));
    for (const venue of ["BINANCE", "BITGET"] as const) {
      const last = syncByVenue.get(venue);
      const age = last ? Date.now() - Date.parse(String(last.synced_at)) : Number.POSITIVE_INFINITY;
      if (!last || !Number.isFinite(age) || age > 6 * 60 * 60 * 1000) {
        try { await syncInstrumentCatalog(env.DB, venue); }
        catch (error) {
          await env.DB.prepare("INSERT INTO market_catalog_sync(venue,synced_at,instrument_count,last_error) VALUES(?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,?) ON CONFLICT(venue) DO UPDATE SET last_error=excluded.last_error")
            .bind(venue, error instanceof Error ? error.message.slice(0,120) : "CATALOG_SYNC_FAILED").run();
        }
      }
    }
    const venue = (url.searchParams.get("venue") ?? "").toUpperCase();
    if (venue && !ALLOWED_VENUES.has(venue)) return json({ error: "unsupported_exchange" }, 400);
    const search = (url.searchParams.get("search") ?? "").trim().toUpperCase().slice(0,32);
    const status = (url.searchParams.get("status") ?? "TRADABLE").toUpperCase();
    const limit = Math.max(1, Math.min(500, Number.parseInt(url.searchParams.get("limit") ?? "500",10) || 500));
    const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "0",10) || 0);
    const filters = [
      ...(venue ? ["i.venue=?"] : []),
      ...(search ? ["(i.symbol LIKE ? OR i.base_asset LIKE ?)"] : []),
      ...(status === "TRADABLE" ? ["((i.venue='BINANCE' AND i.status='TRADING') OR (i.venue='BITGET' AND i.status='normal'))"] : []),
    ];
    const params: (string|number)[] = [];
    if (venue) params.push(venue);
    if (search) params.push("%"+search+"%","%"+search+"%");
    const where = filters.length ? " WHERE "+filters.join(" AND ") : "";
    const result = await env.DB.prepare(
      "SELECT i.venue,i.symbol,i.base_asset AS baseAsset,i.quote_asset AS quoteAsset,i.contract_type AS contractType,i.status,i.quantity_step AS quantityStep,i.minimum_quantity AS minimumQuantity,i.maximum_quantity AS maximumQuantity,i.price_tick AS priceTick,i.minimum_notional AS minimumNotional,i.maximum_leverage AS maximumLeverage,i.synced_at AS syncedAt,CASE WHEN w.enabled=1 THEN 1 ELSE 0 END AS selected FROM market_instruments i LEFT JOIN market_watchlist w ON w.uid=? AND w.venue=i.venue AND w.symbol=i.symbol"+where+" ORDER BY i.venue,i.symbol LIMIT ? OFFSET ?",
    ).bind(uid,...params,limit,offset).all();
    const counts = await env.DB.prepare(
      "SELECT venue,COUNT(*) AS total,SUM(CASE WHEN (venue='BINANCE' AND status='TRADING') OR (venue='BITGET' AND status='normal') THEN 1 ELSE 0 END) AS tradable FROM market_instruments GROUP BY venue",
    ).all();
    const sync = await env.DB.prepare("SELECT venue,synced_at,instrument_count,last_error FROM market_catalog_sync ORDER BY venue").all();
    return json({ instruments: result.results, counts: counts.results, sync: sync.results, limit, offset, statusFilter: status });
  }

  if (url.pathname === "/v1/market/watchlist" && request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT w.venue,w.symbol,w.enabled,i.base_asset AS baseAsset,i.status,i.quantity_step AS quantityStep,i.price_tick AS priceTick FROM market_watchlist w JOIN market_instruments i ON i.venue=w.venue AND i.symbol=w.symbol WHERE w.uid=? AND w.enabled=1 ORDER BY w.venue,w.symbol",
    ).bind(uid).all();
    return json({ watchlist: result.results, maxPerUser: 3 });
  }

  if (url.pathname === "/v1/market/watchlist" && request.method === "POST") {
    let body: { venue?: unknown; symbol?: unknown; enabled?: unknown };
    try { body = await request.json() as typeof body; } catch { return json({ error: "invalid_json" },400); }
    const venue = typeof body.venue === "string" ? body.venue.toUpperCase() : "";
    const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
    const enabled = body.enabled !== false;
    if (!ALLOWED_VENUES.has(venue) || !/^[A-Z0-9]{2,40}USDT$/.test(symbol)) return json({ error:"invalid_market_selection" },400);
    if (enabled) {
      const instrument = await env.DB.prepare(
        "SELECT status FROM market_instruments WHERE venue=? AND symbol=?",
      ).bind(venue,symbol).first<{status:string}>();
      const tradable = instrument && (venue === "BINANCE" ? instrument.status === "TRADING" : instrument.status === "normal");
      if (!tradable) return json({ error:"instrument_not_tradable" },422);
      const own = await env.DB.prepare("SELECT COUNT(*) AS count FROM market_watchlist WHERE uid=? AND enabled=1").bind(uid).first<{count:number}>();
      const existing = await env.DB.prepare("SELECT enabled FROM market_watchlist WHERE uid=? AND venue=? AND symbol=?").bind(uid,venue,symbol).first<{enabled:number}>();
      if (!existing?.enabled && (own?.count ?? 0) >= 3) return json({ error:"WATCHLIST_LIMIT_REACHED",limit:3 },409);
      const global = await env.DB.prepare("SELECT COUNT(DISTINCT symbol) AS count,MAX(CASE WHEN symbol=? THEN 1 ELSE 0 END) AS already_selected FROM market_watchlist WHERE venue=? AND enabled=1").bind(symbol,venue).first<{count:number;already_selected:number}>();
      if (!existing?.enabled && global?.already_selected !== 1 && (global?.count ?? 0) >= 8) return json({ error:"VENUE_SUBSCRIPTION_CAP_REACHED",limit:8 },409);
      await env.DB.prepare(
        "INSERT INTO market_watchlist(uid,venue,symbol,enabled) VALUES(?,?,?,1) ON CONFLICT(uid,venue,symbol) DO UPDATE SET enabled=1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
      ).bind(uid,venue,symbol).run();
    } else {
      await env.DB.prepare("UPDATE market_watchlist SET enabled=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND venue=? AND symbol=?")
        .bind(uid,venue,symbol).run();
    }
    const id = env.MARKET_FEED.idFromName("primary");
    const feedStatus = await env.MARKET_FEED.get(id).fetch("https://market-feed.internal/ensure");
    const watchlist = await env.DB.prepare("SELECT venue,symbol FROM market_watchlist WHERE uid=? AND enabled=1 ORDER BY venue,symbol").bind(uid).all();
    return json({ updated:true, venue, symbol, enabled, watchlist:watchlist.results, feedSyncRequested:feedStatus.ok });
  }

  if (url.pathname === "/v1/market/snapshot" && request.method === "GET") {
    const selected = await env.DB.prepare(
      "SELECT venue,symbol FROM market_watchlist WHERE uid=? AND enabled=1 ORDER BY venue,symbol",
    ).bind(uid).all<{venue:string;symbol:string}>();
    let expected: Array<{venue:string;symbol:string}> = selected.results;
    if (expected.length === 0) {
      const defaults = await env.DB.prepare(
        "SELECT venue,symbol FROM market_instruments WHERE ((venue='BINANCE' AND status='TRADING') OR (venue='BITGET' AND status='normal')) AND symbol IN ('BTCUSDT','SOPHUSDT','XAUTUSDT') ORDER BY venue,CASE symbol WHEN 'BTCUSDT' THEN 1 WHEN 'SOPHUSDT' THEN 2 ELSE 3 END",
      ).all<{venue:string;symbol:string}>();
      expected = defaults.results;
      if (expected.length === 0) expected = [...DEFAULT_PERPETUAL_SYMBOLS.flatMap((symbol) => [{venue:"BINANCE",symbol},{venue:"BITGET",symbol}])];
    }
    const result = await env.DB.prepare(
      "SELECT provider,symbol,price_i,bid_i,ask_i,event_time,received_at FROM (SELECT provider,symbol,price_i,bid_i,ask_i,event_time,received_at,ROW_NUMBER() OVER(PARTITION BY provider,symbol ORDER BY event_time DESC,id DESC) AS rn FROM market_ticks) WHERE rn=1 ORDER BY provider,symbol",
    ).all<{ provider: string; symbol: string; price_i: number; bid_i: number | null; ask_i: number | null; event_time: string; received_at: string }>();
    const ticks = result.results.map((tick) => ({ ...tick, ageMs: Date.now() - Date.parse(tick.event_time) }));
    const feeds = expected.map(({venue,symbol}) => {
      const tick = ticks.find((item) => item.provider === venue && item.symbol === symbol);
      return { venue, symbol, status: tick && Number.isFinite(tick.ageMs) && tick.ageMs >= 0 && tick.ageMs <= 45_000 ? "FRESH" : "STALE_OR_MISSING", ageMs: tick?.ageMs ?? null };
    });
    return json({
      provider: "BINANCE_BITGET_WEBSOCKETS",
      connected: feeds.length > 0 && feeds.every((feed) => feed.status === "FRESH"),
      feeds, ticks: ticks.filter((tick) => expected.some((item) => item.venue === tick.provider && item.symbol === tick.symbol)),
      pricesHidden: false,
      monetaryScale: 10_000_000_000,
      note: "Live quotes are sourced from Binance and Bitget public perpetual-futures WebSocket feeds. Each quote includes exchange event time and server receipt time; stale feeds must be visibly marked.",
    });
  }

  if (url.pathname === "/v1/market/candles" && request.method === "GET") {
    const venue = (url.searchParams.get("venue") ?? "").toUpperCase();
    const symbol = (url.searchParams.get("symbol") ?? "").toUpperCase();
    const interval = url.searchParams.get("interval") ?? "1m";
    const allowedIntervals = new Set(["1m","5m","15m","1h","4h"]);
    const limit = Math.min(100, Math.max(20, Number(url.searchParams.get("limit") ?? 60) || 60));
    if ((venue !== "BINANCE" && venue !== "BITGET") || !/^[A-Z0-9]{2,40}USDT$/.test(symbol) || !allowedIntervals.has(interval)) {
      return json({ error: "invalid_candle_request" }, 400);
    }
    const instrument = await env.DB.prepare(
      "SELECT status FROM market_instruments WHERE venue=? AND symbol=?",
    ).bind(venue, symbol).first<{status:string}>();
    const tradable = instrument && (venue === "BINANCE" ? instrument.status === "TRADING" : instrument.status === "normal");
    if (!tradable) return json({ error: "instrument_not_tradable" }, 422);
    try {
      const endpoint = venue === "BINANCE"
        ? "https://fapi.binance.com/fapi/v1/klines?symbol="+encodeURIComponent(symbol)+"&interval="+interval+"&limit="+limit
        : "https://api.bitget.com/api/v2/mix/market/candles?symbol="+encodeURIComponent(symbol)+"&granularity="+(BITGET_GRANULARITY[interval] ?? interval)+"&productType=USDT-FUTURES&limit="+limit;
      const response = await fetch(endpoint, { headers: { accept: "application/json" } });
      if (!response.ok) return json({ error: "market_candles_upstream_unavailable", venue, upstreamStatus: response.status }, 502);
      const payload = await response.json() as { code?: string; data?: unknown; msg?: string } | unknown[];
      let rows: unknown[];
      if (venue === "BINANCE") {
        if (!Array.isArray(payload)) throw new Error("invalid_binance_candle_payload");
        rows = payload;
      } else {
        const bitget = payload as { code?: string; data?: unknown; msg?: string };
        if (bitget.code !== "00000" || !Array.isArray(bitget.data)) throw new Error("invalid_bitget_candle_payload");
        rows = bitget.data;
      }
      const candles = rows.map((row) => {
        if (!Array.isArray(row) || row.length < 5) return null;
        const [time, open, high, low, close, volume] = row;
        const values = [open, high, low, close].map(Number);
        const timestamp = Number(time);
        if (!Number.isFinite(timestamp) || values.some((value) => !Number.isFinite(value) || value <= 0)) return null;
        return { time: timestamp, open: String(open), high: String(high), low: String(low), close: String(close), volume: String(volume ?? "0") };
      }).filter((candle): candle is NonNullable<typeof candle> => candle !== null)
        .sort((a,b) => a.time-b.time);
      if (candles.length < 2) return json({ error: "insufficient_market_candles", venue, symbol }, 502);
      return json({ venue, symbol, interval, candles, source: venue === "BINANCE" ? "BINANCE_USDT_PERPETUAL_REST" : "BITGET_USDT_FUTURES_REST", fetchedAt: new Date().toISOString(), stale: false });
    } catch (error) {
      return json({ error: "market_candles_unavailable", venue, symbol, reason: error instanceof Error ? error.message : "upstream_error" }, 502);
    }
  }

  if (url.pathname === "/v1/controls/emergency-stop/clear" && request.method === "POST") {
    if (principal.claims.platformAdmin !== true) return json({ error: "platform_admin_required" }, 403);
    const statements = await env.DB.batch([
      env.DB.prepare(
        "UPDATE global_controls SET emergency_stop=0,enabled=0,reason='emergency_stop_cleared_activation_still_required',version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? RETURNING *",
      ).bind(uid),
      env.DB.prepare("UPDATE strategy_controls SET enabled=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=?").bind(uid),
      env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,?,? WHERE changes()>0")
        .bind(uid, uid, "EMERGENCY_STOP_CLEARED", JSON.stringify({ clearedBy: uid })),
    ]);
    const result = statements[0]?.results?.[0] as Record<string, unknown> | undefined;
    if (!result) return json({ error: "account_not_initialized" }, 409);
    return json({ control: result, activationRequired: true });
  }

  return json({ error: "not_found" }, 404);
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil((async () => {
      for (const venue of ["BINANCE", "BITGET"] as const) {
        const last = await env.DB.prepare("SELECT synced_at FROM market_catalog_sync WHERE venue=?").bind(venue).first<{synced_at:string}>();
        const age = last ? Date.now() - Date.parse(last.synced_at) : Number.POSITIVE_INFINITY;
        if (!last || !Number.isFinite(age) || age > 6 * 60 * 60 * 1000) {
          try { await syncInstrumentCatalog(env.DB, venue); }
          catch (error) {
            await env.DB.prepare("INSERT INTO market_catalog_sync(venue,synced_at,instrument_count,last_error) VALUES(?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,?) ON CONFLICT(venue) DO UPDATE SET last_error=excluded.last_error")
              .bind(venue,error instanceof Error ? error.message.slice(0,120) : "CATALOG_SYNC_FAILED").run();
          }
        }
      }
      const id = env.MARKET_FEED.idFromName("primary");
      await env.MARKET_FEED.get(id).fetch("https://market-feed.internal/ensure");
      await enforceDemoExits(env.DB, null).catch(() => []);
    })());
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ service: "jp-sigma-fx-api", status: "ok", execution: "demo-only" });
    }

    if (url.pathname === "/ready" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT version FROM schema_migrations LIMIT 1").first();
        return json({ status: "ready", database: "connected", migrations: "present" });
      } catch {
        return json({ status: "not_ready", database: "unavailable_or_migrations_missing" }, 503);
      }
    }

    if (!url.pathname.startsWith("/v1/")) return json({ error: "not_found" }, 404);
    const principal = await authenticate(request, env);
    if (principal instanceof Response) return principal;
    try {
      return await handleAuthenticated(request, await withStoredSecrets(env), principal, env);
    } catch {
      return json({ error: "internal_error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
