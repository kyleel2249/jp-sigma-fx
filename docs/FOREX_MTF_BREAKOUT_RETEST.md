# Forex H4/H1/M5 Breakout and Retest
Strategy ID: `FOREX:MTF_BREAK_RETEST`.

## Scope
Dedicated strategy whitelist: GBPUSD, GBPUSDT, EURUSD, AUDUSD, NZDUSD, USDJPY, USDCAD, USDCHF, GBPJPY, EURGBP and EURJPY. This does not change Gold, crypto or other strategy policies.

## Workflow
1. Atlas / H4 Trend Agent: establish directional bias from completed H4 structure and EMA20/EMA50 alignment.
2. Vega / H4 Zone Agent: identify the prior 20 completed H4 candles' structural high/low as resistance/support.
3. Vector / H1 Structure Agent: require a completed H1 candle body close beyond the H4 zone; wick-only breaks do not qualify.
4. Lyra / Retest Agent: monitor return to the broken zone, breakout freshness and session suitability.
5. Vector / M5 Confirmation Agent: require a completed M5 directional rejection candle at the retest zone.
6. Sage: independent regime, macro/event context and validation veto.
7. Execution Agent: route only after central session, Critic/strategy approval and risk gates.

## Direction
- Long: bullish H4 bias, H1 close above H4 resistance, M5 retest and bullish rejection.
- Short: bearish H4 bias, H1 close below H4 support, M5 retest and bearish rejection.

## Execution boundary
The Kotlin evaluator emits a Day signal attributed to `day_vector`; existing central approvals remain mandatory. Market-data availability does not prove broker execution support. GBPUSD and other spot-FX pairs remain paper/research-only until an FX-capable execution adapter, symbol metadata, sizing and server-side order validation exist. GBPUSDT may route to a USDT perpetual only after the exchange confirms that exact contract is listed and tradable. Backtest and forward-test each pair/session independently before live promotion.

## Assignments
| Existing bot | ID | Responsibility |
|---|---|---|
| Atlas | `day_atlas` | H4 trend and directional structure |
| Vega | `day_vega` | H4 support/resistance zones and liquidity |
| Vector | `day_vector` | H1 structural close-breakout and M5 entry confirmation; signal owner |
| Lyra | `day_lyra` | Session suitability and retest freshness |
| Sage | `day_sage` | Macro, regime and independent validation |
| Execution Agent | `execution_agent` | Central order execution after all approvals |

Critic audits this strategy separately for every pair and session.
