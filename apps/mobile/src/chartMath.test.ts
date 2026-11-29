import test from 'node:test';
import assert from 'node:assert/strict';
import {MAX_CANDLES,bitgetChannel,bitgetGranularity,bitgetSubscribeMessage,binanceStreamUrl,changePercent,formatPrice,gridPrices,isValidSymbol,mergeCandle,parseBinanceKline,parseBitgetMessage,priceScale,priceToY,sma,yToPrice,nearestLevel,clampWindow,toCandle,type Candle} from './chartMath';

const c=(time:number,o:number,h:number,l:number,cl:number,v=1):Candle=>({time,open:o,high:h,low:l,close:cl,volume:v});

test('toCandle parses numeric strings and rejects invalid data',()=>{
  assert.deepEqual(toCandle({time:'1000',open:'1',high:'2',low:'0.5',close:'1.5',volume:'9'}),c(1000,1,2,0.5,1.5,9));
  assert.equal(toCandle({time:1,open:'x',high:'2',low:'1',close:'1'}),null);
  assert.equal(toCandle({time:1,open:'1',high:'1',low:'2',close:'1'}),null,'high below low');
  assert.equal(toCandle({time:1,open:'0',high:'2',low:'1',close:'1'}),null,'non-positive price');
});

test('mergeCandle appends, replaces the forming candle, patches older ones and caps length',()=>{
  const base=[c(1,1,1,1,1),c(2,1,2,1,2)];
  assert.equal(mergeCandle(base,c(3,2,3,2,3)).length,3);
  const replaced=mergeCandle(base,c(2,1,5,1,4));
  assert.equal(replaced.length,2);assert.equal(replaced[1]!.close,4);
  assert.equal(mergeCandle(base,c(0,1,1,1,1)),base,'unknown older candle ignored');
  assert.equal(mergeCandle(base,c(1,1,9,1,9))[0]!.high,9);
  const long=Array.from({length:MAX_CANDLES},(_,i)=>c(i+1,1,1,1,1));
  const next=mergeCandle(long,c(MAX_CANDLES+1,1,1,1,1));
  assert.equal(next.length,MAX_CANDLES);assert.equal(next[0]!.time,2);
});

test('price scale, y mapping and grid stay inside the plot',()=>{
  const list=[c(1,10,20,5,15),c(2,15,30,10,12)];
  const s=priceScale(list);
  assert.ok(s.min<5&&s.max>30);
  assert.ok(priceToY(30,s,200)>=0&&priceToY(5,s,200)<=200);
  assert.ok(priceToY(30,s,200)<priceToY(5,s,200),'higher price is nearer the top');
  const flat=priceScale([c(1,10,10,10,10)]);
  assert.ok(flat.max>flat.min);
  assert.equal(gridPrices(s,3).length,3);
});

test('formatPrice scales decimals to price magnitude',()=>{
  assert.equal(formatPrice(64250.5),'64,250.50');
  assert.equal(formatPrice(0.00001234),'0.00001234');
  assert.equal(formatPrice(NaN),'—');
});

test('changePercent uses first open and last close',()=>{
  assert.equal(changePercent([c(1,100,110,90,105),c(2,105,125,100,120)]),20);
  assert.equal(changePercent([c(1,1,1,1,1)]),null);
});

test('Bitget granularity is case-sensitive for hours and channel names follow it',()=>{
  assert.equal(bitgetGranularity('1h'),'1H');
  assert.equal(bitgetGranularity('4h'),'4H');
  assert.equal(bitgetGranularity('15m'),'15m');
  assert.equal(bitgetChannel('1h'),'candle1H');
  assert.deepEqual(JSON.parse(bitgetSubscribeMessage('BTCUSDT','5m')),{op:'subscribe',args:[{instType:'USDT-FUTURES',channel:'candle5m',instId:'BTCUSDT'}]});
  assert.equal(binanceStreamUrl('BTCUSDT','1m'),'wss://fstream.binance.com/ws/btcusdt@kline_1m');
});

test('stream payload parsers',()=>{
  const bin=parseBinanceKline({e:'kline',k:{t:1000,o:'1',h:'2',l:'0.5',c:'1.5',v:'10'}});
  assert.deepEqual(bin,c(1000,1,2,0.5,1.5,10));
  assert.equal(parseBinanceKline({e:'other'}),null);
  const msg={action:'update',arg:{instType:'USDT-FUTURES',channel:'candle1H',instId:'BTCUSDT'},data:[['1695685500000','27000','27000.5','26999','27000.5','0.057','1539.0','1539.0']]};
  assert.equal(parseBitgetMessage(msg,'BTCUSDT','1h').length,1);
  assert.equal(parseBitgetMessage(msg,'BTCUSDT','1m').length,0,'wrong channel ignored');
  assert.equal(parseBitgetMessage(msg,'ETHUSDT','1h').length,0,'wrong symbol ignored');
  assert.equal(parseBitgetMessage({event:'subscribe'},'BTCUSDT','1h').length,0);
});

test('symbol validation',()=>{
  assert.ok(isValidSymbol('BTCUSDT'));
  assert.ok(!isValidSymbol('btcusdt'));
  assert.ok(!isValidSymbol('BTC-USD'));
});

test('sma returns null until the window is full and then the rolling mean',()=>{
  const list=[1,2,3,4,5].map((x,i)=>c(i,x,x,x,x));
  assert.deepEqual(sma(list,3),[null,null,2,3,4]);
  assert.deepEqual(sma(list,0),[null,null,null,null,null]);
  assert.deepEqual(sma([],3),[]);
});

test('yToPrice inverts priceToY',()=>{
  const sc={min:90,max:110};
  for(const p of [90,95,100,109.5])assert.ok(Math.abs(yToPrice(priceToY(p,sc,200),sc,200)-p)<1e-9);
});
test('nearestLevel picks the closest line inside the tolerance',()=>{
  const lv=[{key:'stop' as const,y:100},{key:'tp' as const,y:110},{key:'entry' as const,y:140}];
  assert.equal(nearestLevel(104,lv),'stop');
  assert.equal(nearestLevel(109,lv),'tp');
  assert.equal(nearestLevel(125,lv,10),null);
  assert.equal(nearestLevel(0,[]),null);
});
test('clampWindow keeps the visible range and pan inside the data',()=>{
  assert.deepEqual(clampWindow(100,60,0),{visible:60,panBack:0});
  assert.deepEqual(clampWindow(100,500,0),{visible:100,panBack:0});
  assert.deepEqual(clampWindow(100,5,0),{visible:20,panBack:0});
  assert.deepEqual(clampWindow(100,60,999),{visible:60,panBack:40});
  assert.deepEqual(clampWindow(100,60,-5),{visible:60,panBack:0});
  assert.deepEqual(clampWindow(30,60,5),{visible:30,panBack:0});
});
