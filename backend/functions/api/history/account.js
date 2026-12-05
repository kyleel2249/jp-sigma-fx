import { handleHistory, historyOptions } from '../../_lib/bitget-history.js';

/** Read-only Bitget account for the Live ledger. */
export const onRequestGet = (context) => handleHistory('account', context);
export const onRequestOptions = historyOptions;
