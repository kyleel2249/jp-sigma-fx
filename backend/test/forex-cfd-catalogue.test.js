import test from 'node:test';
import assert from 'node:assert/strict';
import {isForexCfdInstrument,cfdTradingState,cfdListingRow,cfdSymbolCategory,normaliseCfdInstrument} from '../functions/_lib/bitget-cfd.js';
import {onRequestGet as instrumentsRoute} from '../functions/api/market/forex-instruments.js';
import {onRequestGet as tickersRoute} from '../functions/api/market/forex-tickers.js';

const row=(symbol,extra={})=>({symbol,symbolCategory:symbol.replace(/\.[a-z0-9]+$/i,''),digits:'5',minVolume:'0.01',maxVolume:'50',stepVolume:'0.01',tickSize:'0.00001',enable:'2',...extra});

test('every forex cross and exotic is recognised, metals, indices and crypto are not',()=>{
 for(const s of ['EURJPY.s','EURGBP.s','AUDCAD.s','GBPNZD','CHFJPY.pro','USDSGD.s','USDHKD','EURNOK.s','USDZAR','USDGHS.s','USDKZT','EURCNH.s'])
  assert.equal(isForexCfdInstrument(row(s)),true,s);
 for(const s of ['XAUUSD.s','XAGUSD','US500','NAS100.s','BTCUSD.s','ETHUSD','USOIL','EUREUR'])
  assert.equal(isForexCfdInstrument(row(s)),false,s);
});

test('Bitget currency fields must agree with the symbol when supplied',()=>{
 assert.equal(isForexCfdInstrument(row('EURJPY.s',{currency:'EUR',priceCurrency:'JPY'})),true);
 assert.equal(isForexCfdInstrument(row('EURJPY.s',{currency:'XAU',priceCurrency:'JPY'})),false);
});

test('any account-mode suffix is stripped for the category',()=>{
 assert.equal(cfdSymbolCategory({symbol:'EURUSD.s'}),'EURUSD');
 assert.equal(cfdSymbolCategory({symbol:'EURUSD.pro'}),'EURUSD');
 assert.equal(cfdSymbolCategory({symbol:'EURUSD.ecn2'}),'EURUSD');
 assert.equal(normaliseCfdInstrument({symbol:'EURUSD.s'}).symbolCategory,'EURUSD','lower-case suffix fallback');
});

test('trading state and listing rows keep non-tradable pairs visible with a reason',()=>{
 assert.equal(cfdTradingState({enable:'2'}),'enabled');
 assert.equal(cfdTradingState({enable:'1'}),'close_only');
 assert.equal(cfdTradingState({enable:'0'}),'disabled');
 assert.equal(cfdTradingState({}),'unknown');
 const ok=cfdListingRow(row('EURJPY.s'));
 assert.equal(ok.tradable,true);assert.equal(ok.base,'EUR');assert.equal(ok.quote,'JPY');assert.equal(ok.note,null);
 const closeOnly=cfdListingRow(row('EURGBP.s',{enable:'1'}));
 assert.equal(closeOnly.tradable,false);assert.match(closeOnly.note,/Close-only/);
 const incomplete=cfdListingRow(row('USDTRY.s',{minVolume:''}));
 assert.equal(incomplete.tradable,false);assert.match(incomplete.note,/lot and price rules/);
});

const env={BITGET_API_KEY:'k',BITGET_SECRET_KEY:'s',BITGET_API_PASSPHRASE:'p'};
function withBitget(handler,fn){const real=globalThis.fetch;globalThis.fetch=async(url)=>handler(String(url));return fn().finally(()=>{globalThis.fetch=real;});}
const ok=data=>new Response(JSON.stringify({code:'00000',data}),{status:200,headers:{'content-type':'application/json'}});
const catalogue=[row('EURUSD.s'),row('EURJPY.s'),row('EURGBP.s',{enable:'1'}),row('XAUUSD.s'),row('US500.s'),row('EURJPY.s')];

test('forex-instruments lists every forex CFD, tradable first, without duplicates',()=>withBitget(()=>ok(catalogue),async()=>{
 const res=await instrumentsRoute({request:new Request('https://x.test/api/market/forex-instruments?r=1'),env});
 const body=await res.json();
 assert.equal(body.ok,true);
 assert.deepEqual(body.instruments.map(i=>i.symbol),['EURJPY.s','EURUSD.s','EURGBP.s']);
 assert.equal(body.tradableCount,2);
 const only=await (await instrumentsRoute({request:new Request('https://x.test/api/market/forex-instruments?tradable=1&r=2'),env})).json();
 assert.deepEqual(only.instruments.map(i=>i.symbol),['EURJPY.s','EURUSD.s']);
}));

test('forex-tickers quotes close-only forex CFDs too',()=>withBitget(url=>url.includes('/tickers')
 ?ok([{symbol:'EURGBP.s',bid1:'0.85',ask1:'0.8501',quoteTime:String(Date.now())},{symbol:'XAUUSD.s',bid1:'2000',ask1:'2000.5',quoteTime:String(Date.now())}])
 :ok(catalogue),async()=>{
 const body=await (await tickersRoute({request:new Request('https://x.test/api/market/forex-tickers?r=3'),env})).json();
 assert.deepEqual(body.tickers.map(t=>t.symbol),['EURGBP.s']);
}));
