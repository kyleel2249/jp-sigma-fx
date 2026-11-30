import type { ExchangeVenue, LiveExchangeEnv } from "./live-exchange.js";
import { hmacSha256Base64 } from "./testnet-execution.js";

export interface TestnetOrderInput {
  venue: ExchangeVenue; symbol:"XAUTUSDT"|"BTCUSDT"|"SOPHUSDT"; side:"BUY"|"SELL";
  quantity:string; referencePrice:string; stopPrice:string; takeProfitPrice:string; clientOrderId:string;
  marginMode?:"isolated"|"crossed";
}
export interface TestnetOrderResult {
  venue:ExchangeVenue;symbol:string;clientOrderId:string;exchangeOrderId:string;accepted:true;
  protection:{stopLoss:"ATTACHED"|"EXCHANGE_CONFIRMED";takeProfit:"ATTACHED"|"EXCHANGE_CONFIRMED"};
}
export class TestnetAdapterError extends Error {
  constructor(public code:string,message:string,public uncertain=false){super(message)}
}
type Fetcher=typeof fetch;
const ALLOWED=new Set(["XAUTUSDT","BTCUSDT","SOPHUSDT"]);
function positive(value:string):boolean{return typeof value==="string"&&/^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)&&Number(value)>0}
function validProtection(input:TestnetOrderInput):boolean{
  if(![input.quantity,input.referencePrice,input.stopPrice,input.takeProfitPrice].every(positive))return false;
  const ref=Number(input.referencePrice),sl=Number(input.stopPrice),tp=Number(input.takeProfitPrice);
  return input.side==="BUY"?sl<ref&&tp>ref:sl>ref&&tp<ref;
}
function record(value:unknown):Record<string,unknown>{return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{}}
async function readJson(response:Response):Promise<Record<string,unknown>>{
  try{const value:unknown=await response.json();if(Array.isArray(value))return{items:value};return record(value)}
  catch{throw new TestnetAdapterError("INVALID_EXCHANGE_RESPONSE","The exchange returned an unreadable response.",true)}
}
function requiredString(value:unknown,code="EXCHANGE_REJECTED"):string{
  if(typeof value!=="string"||!value)throw new TestnetAdapterError(code,"The exchange response did not contain the required order identifier.",true);
  return value;
}
async function bitgetRequest(env:LiveExchangeEnv,path:string,method:"GET"|"POST",body:Record<string,unknown>|null,query:string,fetcher:Fetcher):Promise<Record<string,unknown>>{
  const key=env.BITGET_FUTURES_API_KEY,secret=env.BITGET_FUTURES_API_SECRET,passphrase=env.BITGET_FUTURES_PASSPHRASE;
  if(!key||!secret||!passphrase)throw new TestnetAdapterError("EXCHANGE_CREDENTIALS_NOT_CONFIGURED","Bitget testnet credentials are missing.");
  const timestamp=String(Date.now()),bodyText=body?JSON.stringify(body):"",requestPath=path+(query?"?"+query:"");
  const signature=await hmacSha256Base64(secret,timestamp+method+requestPath+bodyText);
  let response:Response;
  try{response=await fetcher("https://api.bitget.com"+requestPath,{method,headers:{"ACCESS-KEY":key,"ACCESS-SIGN":signature,"ACCESS-TIMESTAMP":timestamp,"ACCESS-PASSPHRASE":passphrase,"Content-Type":"application/json",locale:"en-US",paptrading:"1"},...(body?{body:bodyText}:{}),signal:AbortSignal.timeout(8_000)})}
  catch{throw new TestnetAdapterError("EXCHANGE_SUBMISSION_UNKNOWN","The Bitget request outcome is uncertain; reconcile by client order ID before retrying.",true)}
  const data=await readJson(response);
  if(!response.ok||data.code!=="00000")throw new TestnetAdapterError("EXCHANGE_REJECTED","Bitget rejected the testnet order or protection request.");
  return data;
}
function samePrice(actual:unknown,expected:string):boolean{return typeof actual==="string"||typeof actual==="number"?Number(actual)===Number(expected):false}
function records(value:unknown):Record<string,unknown>[] {return Array.isArray(value)?value.map(record):[]}

export async function submitTestnetMarketOrder(env:LiveExchangeEnv,input:TestnetOrderInput,fetcher:Fetcher=fetch):Promise<TestnetOrderResult>{
  if(env.LIVE_EXCHANGE_ENVIRONMENT==="PRODUCTION")throw new TestnetAdapterError("PRODUCTION_LOCKED","Production order execution is disabled.");
  if(!ALLOWED.has(input.symbol))throw new TestnetAdapterError("UNSUPPORTED_SYMBOL","This contract has not been individually approved for testnet execution.");
  if(!/^[A-Za-z0-9_-]{8,36}$/.test(input.clientOrderId))throw new TestnetAdapterError("INVALID_CLIENT_ORDER_ID","The client order ID is invalid.");
  if(!validProtection(input))throw new TestnetAdapterError("INVALID_ORDER_PROTECTION","Quantity, reference price, stop-loss and take-profit must be valid, and both exits must be on the correct side of the reference price.");
  const accounts=await bitgetRequest(env,"/api/v2/mix/account/accounts","GET",null,"productType=USDT-FUTURES",fetcher);
  const list=Array.isArray(accounts.data)?accounts.data as Record<string,unknown>[]:[];
  const account=list.find(item=>item.marginCoin==="USDT");
  if(!account||account.posMode!=="one_way_mode"||!["isolated","crossed"].includes(String(account.marginMode)))throw new TestnetAdapterError("UNSUPPORTED_POSITION_MODE","Bitget must report One-way Mode for the USDT futures account. The adapter will not change account settings.");
  const body={symbol:input.symbol,productType:"USDT-FUTURES",marginMode:String(account.marginMode),marginCoin:"USDT",size:input.quantity,side:input.side.toLowerCase(),orderType:"market",clientOid:input.clientOrderId,presetStopLossPrice:input.stopPrice,presetStopSurplusPrice:input.takeProfitPrice};
  const result=await bitgetRequest(env,"/api/v2/mix/order/place-order","POST",body,"",fetcher);
  const data=record(result.data),exchangeOrderId=requiredString(data.orderId??data.clientOid,"ORDER_NOT_CONFIRMED");
  return{venue:"BITGET",symbol:input.symbol,clientOrderId:input.clientOrderId,exchangeOrderId,accepted:true,protection:{stopLoss:"ATTACHED",takeProfit:"ATTACHED"}};
}

/** Read back exchange-side state; an acknowledgement alone is never sufficient. */
export async function verifyTestnetProtection(env:LiveExchangeEnv,input:TestnetOrderInput,fetcher:Fetcher=fetch):Promise<{positionOpen:true;stopLossConfirmed:true;takeProfitConfirmed:true}>{
  if(env.LIVE_EXCHANGE_ENVIRONMENT==="PRODUCTION")throw new TestnetAdapterError("PRODUCTION_LOCKED","Production reconciliation is disabled.");
  const result=await bitgetRequest(env,"/api/v2/mix/position/single-position","GET",null,"productType=USDT-FUTURES&symbol="+encodeURIComponent(input.symbol)+"&marginCoin=USDT",fetcher);
  const position=record(result.data);
  if(Number(position.total??position.available??0)<=0)throw new TestnetAdapterError("POSITION_NOT_FOUND","Bitget has no open position matching the submitted testnet order.",true);
  if(!samePrice(position.stopLoss,input.stopPrice)||!samePrice(position.takeProfit,input.takeProfitPrice)||!position.stopLossId||!position.takeProfitId)throw new TestnetAdapterError("PROTECTION_NOT_CONFIRMED","Bitget position exists but persisted stop-loss and take-profit values and IDs could not both be verified.",true);
  return{positionOpen:true,stopLossConfirmed:true,takeProfitConfirmed:true};
}

/** Testnet-only close. Success is returned only after a separate flat-position read. */
export async function emergencyCloseTestnetPosition(env:LiveExchangeEnv,venue:ExchangeVenue,symbol:TestnetOrderInput["symbol"],fetcher:Fetcher=fetch):Promise<{venue:ExchangeVenue;symbol:string;flat:true}>{
  if(env.LIVE_EXCHANGE_ENVIRONMENT==="PRODUCTION")throw new TestnetAdapterError("PRODUCTION_LOCKED","Production emergency close is disabled.");
  const query="productType=USDT-FUTURES&symbol="+encodeURIComponent(symbol)+"&marginCoin=USDT";
  const before=await bitgetRequest(env,"/api/v2/mix/position/single-position","GET",null,query,fetcher),position=record(before.data);
  if(position.total===undefined||!Number.isFinite(Number(position.total))||Number(position.total)<0)throw new TestnetAdapterError("POSITION_STATE_UNKNOWN","Bitget did not return a verifiable position quantity.",true);
  if(Number(position.total)>0)await bitgetRequest(env,"/api/v2/mix/order/close-positions","POST",{productType:"USDT-FUTURES",symbol},"",fetcher);
  const after=await bitgetRequest(env,"/api/v2/mix/position/single-position","GET",null,query,fetcher),afterPosition=record(after.data);
  if(afterPosition.total===undefined||!Number.isFinite(Number(afterPosition.total))||Number(afterPosition.total)!==0)throw new TestnetAdapterError("EMERGENCY_CLOSE_UNCONFIRMED","Bitget has not confirmed that the position is flat.",true);
  return{venue,symbol,flat:true};
}
