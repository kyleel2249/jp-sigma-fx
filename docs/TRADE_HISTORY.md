# Trade history and downloads

Download from the Trade tab (bottom log panel) or the Agents tab, under **History and downloads**: pick Today, 7 days or All, then TXT, PDF or Share PDF.

## What is kept
- Trade logs: every log line and agent event, one file per day in app storage (`history/`). Never trimmed.
- Trade journal: every closed trade report (`history/trade_journal.jsonl`).
- Live order records: finished orders move to `order_history.jsonl` instead of being deleted.

The screen shows only the most recent entries; downloads contain the full history for the chosen range.

## Limits
- Reports still saved by earlier versions are imported. Older log lines were held only in memory and cannot be recovered.
- History lives on the phone. Uninstalling or clearing app data deletes it, so download copies you want to keep.
- An active bot writes a lot. For long histories prefer TXT, or PDF with Today or 7 days.
