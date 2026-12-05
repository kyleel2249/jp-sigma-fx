import { handleHistory, historyOptions } from '../../_lib/bitget-history.js';

/** Read-only Bitget positions for the Live ledger. */
export const onRequestGet = (context) => handleHistory('positions', context);
export const onRequestOptions = historyOptions;
