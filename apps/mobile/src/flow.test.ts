import test from 'node:test';
import assert from 'node:assert/strict';
import {ageSeconds,canTrade,compositeBar,dirArrow,fmtNotional,gradeLabel,orderBody,scoreBar,wallLevels,type FlowResponse} from './flow';

const resp=(over:Partial<FlowResponse>={},ok=true):FlowResponse=>({venue:'BINANCE',symbol:'BTCUSDT',fetchedAt:1000,errors:[],
  analysis:{ok,direction:'BULLISH',composite:70,grade:'HIGH',side:'BUY',confidence:.85,components:[],gates:[],warnings:[],mid:100,spreadBps:1,
    walls:{bids:[{side:'BID',price:99.95,qty:500,notional:5e4,distanceBps:5,multiple:6.2,share:.3}],asks:[{side:'ASK',price:100.4,qty:300,notional:3e4,distanceBps:40,multiple:4.4,share:.2}]},
    delta:null,events:[],mtf:{perTf:[],bias:1},plan:{valid:true,side:'BUY',entry:100,stop:99.64,takeProfit:100.72,rewardRisk:2,stopDistanceBps:36}},
  order:{side:'BUY',quantityI:2e10,quantity:2,stopPriceI:99.64e10,takeProfitI:100.72e10,riskAmount:.72},riskPreview:{approved:true},...over});

test('score bars are centered and clamped',()=>{
  assert.deepEqual(scoreBar(0),{left:50,width:0,positive:true});
  assert.deepEqual(scoreBar(1),{left:50,width:50,positive:true});
  assert.deepEqual(scoreBar(-0.5),{left:25,width:25,positive:false});
  assert.equal(scoreBar(9).width,50);assert.equal(scoreBar(NaN).width,0);
  assert.deepEqual(compositeBar(-100),{left:0,width:50,positive:false});
});
test('formatting',()=>{
  assert.equal(fmtNotional(1_250_000),'$1.25M');assert.equal(fmtNotional(4200),'$4.2K');assert.equal(fmtNotional(12),'$12');assert.equal(fmtNotional(3e9),'$3.00B');assert.equal(fmtNotional(NaN),'—');
  assert.equal(gradeLabel('HIGH'),'High conviction');assert.equal(gradeLabel('NONE'),'No signal');
  assert.equal(dirArrow('UP'),'↑');assert.equal(dirArrow('DOWN'),'↓');assert.equal(dirArrow('FLAT'),'→');
  assert.equal(ageSeconds(1000,6400),5);assert.equal(ageSeconds(5000,1000),0);
});
test('wall lines appear only for the analysed pair',()=>{
  const lv=wallLevels(resp(),'BINANCE','BTCUSDT');
  assert.deepEqual(lv.map(l=>l.key),['bidWall','askWall']);
  assert.equal(lv[0]!.label,'BID WALL 6.2x');
  assert.deepEqual(wallLevels(resp(),'BITGET','BTCUSDT'),[]);
  assert.deepEqual(wallLevels(resp(),'BINANCE','ETHUSDT'),[]);
  assert.deepEqual(wallLevels(null,'BINANCE','BTCUSDT'),[]);
});
test('trading requires passing gates and an approved dry run',()=>{
  assert.equal(canTrade(resp()),true);
  assert.equal(canTrade(resp({},false)),false);
  assert.equal(canTrade(resp({riskPreview:{approved:false,code:'DAILY_LOSS_LIMIT'}})),false);
  assert.equal(canTrade(resp({order:null})),false);
  assert.equal(canTrade(null),false);
});
test('order body uses the server plan and a unique id',()=>{
  const b=orderBody(resp(),1000,.5)!;
  assert.equal(b.venue,'BINANCE');assert.equal(b.side,'BUY');assert.equal(b.quantity,'2');assert.equal(b.stopPrice,'99.64');assert.equal(b.takeProfit,'100.72');
  assert.match(String(b.clientOrderId),/^app-of-btcusdt-/);
  assert.notEqual(orderBody(resp(),1000,.1)!.clientOrderId,b.clientOrderId);
  assert.equal(orderBody(resp({},false)),null);
});
