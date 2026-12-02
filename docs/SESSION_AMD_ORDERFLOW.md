# Session AMD and Order-Flow Integration

## Session model

The app classifies overlapping exchange-local sessions using IANA time zones, so London and New York daylight-saving changes are respected:

- Sydney: 07:00–16:00 Australia/Sydney
- Tokyo: 09:00–18:00 Asia/Tokyo
- London: 08:00–17:00 Europe/London
- New York: 08:00–17:00 America/New_York

The Asian reference range currently uses Tokyo 09:00–15:00 local time. London/New York opening windows are 08:00–10:30 local time. The engine reports accumulation, manipulation, distribution, transition, or insufficient data. A manipulation label is a wait state, not a short/long instruction. A sweep/reclaim supplies a provisional directional hypothesis; a later high-body, elevated-volume displacement candle can classify distribution.

## Order-book strategy

The order-book strategy uses the top ten valid bid/ask levels to calculate notional depth, depth imbalance, spread in basis points, a quality score and a reference-price sanity check. A strong opposing imbalance can veto a candidate. Missing, crossed, too-wide, too-thin or stale-by-reference data fails closed for new bot entries. Neutral book pressure does not invent a direction.

A snapshot imbalance is not proof of executed absorption, spoofing, hidden liquidity or institutional intent. It must be corroborated by candle structure and existing multi-timeframe checks.

## Integration

- The live Market chart adds Asian high/low levels and latest-candle AMD/order-flow tags.
- The Market HUD displays session, AMD phase, book bias, quality and warnings.
- The fast bot timeframe receives the session AMD and live order-book votes through the shared strategy library.
- The bot still requires candle-based SMC/structure confirmation, 5m/15m alignment, 1h non-contradiction, fresh executable price and existing risk/execution approvals.
- Existing Bitget/Bybit execution routes and safety gates are unchanged.

## Limitations

Session timing is a heuristic for 24/7 crypto markets, not a guarantee that a session will accumulate, manipulate or distribute. The current order-book model uses snapshots; it does not yet calculate trade-print delta, queue position, replenishment/absorption over time, spoofing likelihood, or realised slippage. No model can know actual institutional intent from public OHLCV and visible depth alone.
