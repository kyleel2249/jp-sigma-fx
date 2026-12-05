import { handleHistory, historyOptions } from '../../_lib/bitget-history.js';

/** Read-only Bitget fills for the Live ledger. */
export const onRequestGet = (context) => handleHistory('fills', context);
export const onRequestOptions = historyOptions;
