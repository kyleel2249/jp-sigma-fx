# Order Flow Sniper

## Purpose

The Order Flow Sniper is an entry-timing advisory evaluated only after the GBPUSD Multi-Timeframe Strategy supplies an eligible direction. It consumes the existing Bitget order-flow snapshot and InstitutionalFootprintEngine assessment. It does not create another market-data pipeline or replace H4/H1/M5 strategy qualification.

## Runtime behaviour

- SUPPORTIVE: footprint direction agrees with the MTF side.
- COUNTERFLOW: footprint direction opposes the MTF side; warning only, never a veto.
- MIXED: evidence is neutral, contradictory, or directionally unresolved.
- UNAVAILABLE: no usable footprint exists or the requested side is invalid.

The 0–100 alignment index is relative evidence alignment, not probability of profit, expected return, or strategy-validation score. It has no minimum threshold.

## Execution invariants

- advisoryOnly=true, mayBlockExecution=false, and mayDelayExecution=false.
- Missing, stale, sampled, weak, mixed, or counter-directional flow never makes an otherwise eligible MTF order ineligible.
- Evaluation failures fall back to an unavailable advisory object and do not interrupt order routing.
- No new provider, credential, worker, Cloudflare endpoint, or exchange permission is introduced.
- Each assessment is written to the existing local DecisionAudit under a stable flow ID derived from the client order ID. Exchange confirmation/rejection and later exchange closure are recorded against that same flow. The assessment is also surfaced in the existing Live activity timeline. When LiveCloseRecorder matches the order to Bitget closed-position history, it appends the exchange-reported net PnL and trade result (WIN/LOSS/FLAT) to the same audit flow and publishes the outcome in that timeline. If Bitget did not supply net PnL, the audit labels net PnL and the win/loss result unavailable while recording gross PnL separately. If no matching exchange history is obtained, PnL remains explicitly unavailable rather than being estimated. Bitget execution and exchange validation remain authoritative.

## Limitations

The footprint is based on observable Bitget prints and displayed book updates. It cannot identify institutions, see all hidden liquidity, or prove spoofing. REST-polled or sampled observations are labelled as such. Historical backtests without historical prints cannot validate this live microstructure layer; evaluate recorded live assessments against actual outcomes before claiming an edge.
