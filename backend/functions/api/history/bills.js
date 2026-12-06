import { handleHistory, historyOptions } from '../../_lib/bitget-history.js';

/** Read-only Bitget bills for the Live ledger. */
export const onRequestGet = (context) => handleHistory('bills', context);
export const onRequestOptions = historyOptions;
