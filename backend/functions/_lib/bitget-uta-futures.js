// Unified Trading Account (UTA) support for forex futures.
// UTA API keys cannot call Classic /api/v2/mix private endpoints. With BITGET_ACCOUNT_MODE=uta every signed Classic
// call is translated here to its /api/v3 equivalent and the answer is returned in the Classic shape callers expect.
import { bitgetHeaders } from './sign.js';

const CATEGORY = 'USDT-FUTURES';
const PREFIX = '/api/v2/mix/';

export function isClassicPrivateCall(env, url, init) {
  return String(env?.BITGET_ACCOUNT_MODE || '').trim().toLowerCase() === 'uta'
    && url.pathname.startsWith(PREFIX)
    && Boolean(init?.headers?.['ACCESS-KEY']);
}

/** UTA client ids are limited to 32 characters. Longer ids map to a stable hash, so retries and lookups still match. */
export async function utaClientOid(id) {
  const value = String(id);
  if (value.length <= 32) return value;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return `h${[...digest].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 31)}`;
}

const reply = (data, status = 200) => new Response(JSON.stringify({ code: '00000', msg: 'success', data }), {
  status, headers: { 'content-type': 'application/json' },
});
const isLong = (value) => ['long', 'buy'].includes(String(value).toLowerCase());

export async function utaTranslate(env, url, init, send) {
  const route = url.pathname.slice(PREFIX.length);
  const query = url.searchParams;
  const body = init.body ? JSON.parse(init.body) : {};

  async function call(method, path, params, payload) {
    const search = params ? `?${new URLSearchParams(params)}` : '';
    const requestPath = `${path}${search}`;
    const text = payload ? JSON.stringify(payload) : '';
    const headers = await bitgetHeaders({
      apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY || env.BITGET_API_SECRET, passphrase: env.BITGET_API_PASSPHRASE,
      method, requestPath, body: text,
    });
    const options = { method, headers };
    if (text) options.body = text;
    if (init.signal) options.signal = init.signal;
    const response = await send(`${url.origin}${requestPath}`, options);
    const json = await response.clone().json().catch(() => null);
    return { response, data: json?.data, ok: response.ok && json?.code === '00000' };
  }

  async function hedgeMode() {
    const result = await call('GET', '/api/v3/account/settings');
    return { ...result, hedge: result.data?.holdMode === 'hedge_mode' };
  }

  const pendingProtection = () => call('GET', '/api/v3/trade/unfilled-strategy-orders', { category: CATEGORY, type: 'tpsl' });
  const rows = (data) => (Array.isArray(data) ? data : data?.list || []);

  if (route === 'position/all-position') {
    const positions = await call('GET', '/api/v3/position/current-position', { category: CATEGORY });
    if (!positions.ok) return positions.response;
    const open = rows(positions.data).filter((p) => Number(p.total ?? p.qty) > 0);
    let protection = [];
    if (open.length) {
      const strategies = await pendingProtection();
      // Reporting a protected position as unprotected would be wrong, so a failed lookup fails the read.
      if (!strategies.ok) return strategies.response;
      protection = rows(strategies.data);
    }
    return reply(open.map((p) => {
      const mine = protection.filter((s) => s.symbol === p.symbol && (!s.posSide || s.posSide === p.posSide));
      return {
        ...p,
        holdSide: p.posSide,
        total: p.total ?? p.qty,
        openPriceAvg: p.avgPrice ?? p.openPriceAvg,
        unrealizedPL: p.unrealisedPnl ?? p.unrealizedPnl,
        takeProfit: mine.find((s) => Number(s.takeProfit) > 0)?.takeProfit ?? p.takeProfit ?? '',
        stopLoss: mine.find((s) => Number(s.stopLoss) > 0)?.stopLoss ?? p.stopLoss ?? '',
      };
    }));
  }

  if (route === 'position/history-position') {
    const params = { category: CATEGORY, limit: query.get('limit') || '100' };
    if (query.get('symbol')) params.symbol = query.get('symbol');
    const start = Number(query.get('startTime'));
    // UTA limits one history query to a 30 day window.
    if (start > 0) params.startTime = String(Math.max(start, Date.now() - 30 * 86_400_000 + 60_000));
    const history = await call('GET', '/api/v3/position/history-position', params);
    if (!history.ok) return history.response;
    return reply({ list: rows(history.data).map((p) => ({
      ...p,
      holdSide: p.posSide,
      openAvgPrice: p.openPriceAvg,
      closeAvgPrice: p.closePriceAvg,
      pnl: p.cumRealisedPnl ?? p.achievedProfits,
      ctime: p.createdTime,
      utime: p.updatedTime,
      openFee: p.openFeeTotal,
      closeFee: p.closeFeeTotal,
    })) });
  }

  // Fills, in the Classic shape. Without this a unified account cannot prove what was actually executed.
  if (route === 'order/fills' || route === 'order/fill-history') {
    const params = { category: CATEGORY, limit: query.get('limit') || '100' };
    for (const name of ['orderId', 'startTime', 'endTime']) if (query.get(name)) params[name] = query.get(name);
    if (query.get('idLessThan')) params.cursor = query.get('idLessThan');
    const end = Number(params.endTime) || Date.now();
    // UTA limits one query to a 30 day window.
    if (Number(params.startTime) > 0) params.startTime = String(Math.max(Number(params.startTime), end - 30 * 86_400_000 + 60_000));
    const fills = await call('GET', '/api/v3/trade/fills', params);
    if (!fills.ok) return fills.response;
    const symbol = query.get('symbol');
    return reply({ endId: fills.data?.cursor ?? null, fillList: rows(fills.data).filter((f) => !symbol || f.symbol === symbol).map((f) => ({
      ...f,
      tradeId: f.execId,
      price: f.execPrice,
      baseVolume: f.execQty,
      quoteVolume: f.execValue,
      profit: f.execPnl,
      cTime: f.createdTime,
      // Classic reports a paid fee as a negative number.
      feeDetail: (Array.isArray(f.feeDetail) ? f.feeDetail : []).map((d) => ({ feeCoin: d.feeCoin, totalFee: String(-Math.abs(Number(d.fee) || 0)) })),
    })) });
  }

  if (route === 'account/set-leverage') {
    return (await call('POST', '/api/v3/account/set-leverage', null, {
      category: CATEGORY, symbol: body.symbol, leverage: String(body.leverage),
    })).response;
  }

  if (route === 'order/place-order') {
    const mode = await hedgeMode();
    if (!mode.ok) return mode.response;
    let closing = false;
    let positionLong = body.side === 'buy';
    let side = body.side;
    if (body.tradeSide === 'close') {
      // Classic hedge form: side names the position being closed.
      closing = true;
      side = positionLong ? 'sell' : 'buy';
    } else if (String(body.reduceOnly).toUpperCase() === 'YES') {
      closing = true;
      positionLong = body.side === 'sell';
    }
    // Hedge mode lets the scalper and the day trader hold opposite sides. Bitget accepts the switch only while the
    // account holds no position or open order, so it is made before an entry; a refusal leaves one-way mode in place.
    if (!closing && !mode.hedge) {
      const switched = await call('POST', '/api/v3/account/set-hold-mode', null, { holdMode: 'hedge_mode' }).catch(() => null);
      mode.hedge = Boolean(switched?.ok);
    }
    if (!closing && !mode.hedge) {
      const held = await call('GET', '/api/v3/position/current-position', { category: CATEGORY });
      const opposite = rows(held.data).some((p) => p.symbol === body.symbol && Number(p.total ?? p.qty) > 0 &&
        String(p.posSide).toLowerCase() === (positionLong ? 'short' : 'long'));
      if (opposite) return new Response(JSON.stringify({ code: 'one_way_opposite_position', msg: 'Enable hedge mode on Bitget to hold long and short together.' }),
        { status: 400, headers: { 'content-type': 'application/json' } });
    }
    const order = {
      category: CATEGORY, symbol: body.symbol, side, qty: String(body.size),
      orderType: body.orderType, marginMode: 'crossed', clientOid: await utaClientOid(body.clientOid),
    };
    if (body.price) order.price = String(body.price);
    if (body.force === 'post_only') order.timeInForce = 'post_only';
    if (mode.hedge) order.posSide = positionLong ? 'long' : 'short';
    else if (closing) order.reduceOnly = 'yes';
    if (body.presetStopSurplusPrice) Object.assign(order, { takeProfit: String(body.presetStopSurplusPrice), tpTriggerBy: 'mark' });
    if (body.presetStopLossPrice) Object.assign(order, { stopLoss: String(body.presetStopLossPrice), slTriggerBy: 'mark' });
    const placed = await call('POST', '/api/v3/trade/place-order', null, order);
    return placed.ok ? reply({ ...placed.data, clientOid: body.clientOid }) : placed.response;
  }

  if (route === 'order/cancel-order') {
    return (await call('POST', '/api/v3/trade/cancel-order', null, {
      category: CATEGORY, symbol: body.symbol, clientOid: await utaClientOid(body.clientOid),
    })).response;
  }

  if (route === 'order/detail') {
    const wanted = query.get('clientOid');
    const found = await call('GET', '/api/v3/trade/order-info', { clientOid: await utaClientOid(wanted) });
    if (!found.ok || !found.data) return found.response;
    return reply({
      ...found.data,
      clientOid: wanted,
      state: found.data.orderStatus,
      baseVolume: found.data.cumExecQty,
      priceAvg: found.data.avgPrice,
    });
  }

  if (route === 'order/place-tpsl-order') {
    const mode = await hedgeMode();
    if (!mode.ok) return mode.response;
    const long = isLong(body.holdSide);
    const posSide = long ? 'long' : 'short';
    const leg = body.planType === 'pos_loss' ? 'stopLoss' : 'takeProfit';
    const trigger = leg === 'stopLoss' ? 'slTriggerBy' : 'tpTriggerBy';
    const strategies = await pendingProtection();
    if (!strategies.ok) return strategies.response;
    const mine = rows(strategies.data).filter((s) => s.symbol === body.symbol && (!s.posSide || s.posSide === posSide));
    const existing = mine.find((s) => Number(s[leg]) > 0) || mine[0];
    const price = { [leg]: String(body.triggerPrice), [trigger]: 'mark' };
    if (existing) {
      const change = { orderId: existing.orderId, ...price };
      if (Number(existing.qty) > 0) change.qty = String(existing.qty);
      return (await call('POST', '/api/v3/trade/modify-strategy-order', null, change)).response;
    }
    const order = { category: CATEGORY, symbol: body.symbol, type: 'tpsl', tpslMode: 'full', ...price };
    if (body.clientOid) order.clientOid = await utaClientOid(body.clientOid);
    if (mode.hedge) order.posSide = posSide;
    else Object.assign(order, { side: long ? 'sell' : 'buy', reduceOnly: 'yes' });
    return (await call('POST', '/api/v3/trade/place-strategy-order', null, order)).response;
  }

  // Anything without a translation goes through unchanged, so Bitget's own refusal is what the caller sees.
  return send(url.toString(), init);
}
