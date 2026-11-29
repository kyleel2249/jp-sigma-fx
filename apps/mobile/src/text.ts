// Display-text helper: ALL-CAPS labels in the code are shown in the Command design's Title Case ("PLACE DEMO ORDER" -> "Place Demo Order").
const KEEP=new Set(['AI','LLM','API','USDT','USD','SL','TP','EMA','MA','MA20','EMA20','BB','VWAP','RSI','MACD','BTC','ETH','P&L','R','APK','ID','UTC','OHLC','VOL','DEMO','LIVE','BUY','SELL','TLS','HTTPS','PERP','FX','JP','PIN','UI','OK','KYC','PNL','SMA','ATR','USDC','D1','JSON','ONNX']);
const SMALL=new Set(['and','of','to','in','for','vs','a','an','the','on','at','by','or','is','via','per']);

export function isAllCaps(s:string):boolean{return /[A-Z]/.test(s)&&!/[a-z]/.test(s)}

/** Title-cases an ALL-CAPS string, keeping acronyms and small words; leaves mixed-case text untouched. */
export function titleCase(s:string):string{
  if(!isAllCaps(s))return s;
  return s.split(/(\s+)/).map((w,i)=>{
    if(/^\s+$/.test(w)||!w)return w;
    const core=w.replace(/[^A-Z0-9&]/g,'');
    if(KEEP.has(core)||/^\d/.test(w))return w;
    const lower=w.toLowerCase();
    if(i>0&&SMALL.has(lower.replace(/[^a-z]/g,'')))return lower;
    return lower.replace(/[a-z]/,c=>c.toUpperCase());
  }).join('');
}
/** Sentence case for small labels ("WIN RATE" -> "Win rate"), keeping acronyms. */
export function sentenceCase(s:string):string{
  if(!isAllCaps(s))return s;
  return s.split(/(\s+)/).map((w,i)=>{
    if(/^\s+$/.test(w)||!w)return w;
    const core=w.replace(/[^A-Z0-9&]/g,'');
    if(KEEP.has(core)||/^\d/.test(w))return w;
    const lower=w.toLowerCase();
    return i===0?lower.replace(/[a-z]/,c=>c.toUpperCase()):lower;
  }).join('');
}
