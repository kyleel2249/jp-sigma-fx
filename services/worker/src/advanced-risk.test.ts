import test from "node:test";
import assert from "node:assert/strict";
import { adaptiveRiskBps, calculateAtrStop, calculatePositionSize, canTransitionIntent, rewardRiskRatio } from "./advanced-risk.js";
import { MONEY_SCALE } from "./risk.js";
const u=Number(MONEY_SCALE);

test("sizes position from risk budget and rounds down to contract step",()=>{
 const r=calculatePositionSize({equityI:10_000*u,entryPriceI:100*u,stopPriceI:99*u,
  requestedRiskBps:10,hardMaxRiskBps:10,maxNotionalBps:10_000,currentExposureI:0,
  quantityStep:"0.01",minimumQuantity:"0.01",maximumQuantity:"100"});
 assert.equal(r.approved,true);
 if(r.approved){assert.equal(r.quantity,"10");assert.equal(r.riskBps,10);}
});
test("portfolio exposure caps quantity",()=>{
 const r=calculatePositionSize({equityI:100*u,entryPriceI:100*u,stopPriceI:99*u,
  requestedRiskBps:100,hardMaxRiskBps:100,maxNotionalBps:10_000,currentExposureI:9_500*u,
  quantityStep:"0.01",minimumQuantity:"0.01",maximumQuantity:"100"});
 assert.equal(r.approved,true);
 if(r.approved) assert.equal(r.quantity,"0.5");
});
test("adaptive risk never increases configured or hard cap",()=>{
 assert.equal(adaptiveRiskBps({configuredRiskBps:50,hardMaxRiskBps:10,drawdownBps:0,consecutiveLosses:0}),10);
 assert.equal(adaptiveRiskBps({configuredRiskBps:10,hardMaxRiskBps:10,drawdownBps:200,consecutiveLosses:0}),5);
 assert.equal(adaptiveRiskBps({configuredRiskBps:10,hardMaxRiskBps:10,drawdownBps:0,consecutiveLosses:5}),5);
});
test("ATR stop rounds distance outward to tick",()=>{
 const r=calculateAtrStop({side:"BUY",entryPriceI:1000,atrI:101,atrMultiplierBps:15_000,priceTickI:10});
 assert.deepEqual(r,{stopPriceI:840,distanceI:160});
});
test("reward risk ratio validates direction",()=>{
 assert.equal(rewardRiskRatio(100,95,110,"BUY"),2);
 assert.equal(rewardRiskRatio(100,105,90,"SELL"),2);
 assert.equal(rewardRiskRatio(100,95,90,"BUY"),null);
});
test("unknown execution intent cannot transition without reconciliation",()=>{
 assert.equal(canTransitionIntent("UNKNOWN","SUBMITTED"),false);
 assert.equal(canTransitionIntent("UNKNOWN","PROTECTED",true),true);
 assert.equal(canTransitionIntent("PROTECTED","SUBMITTING",true),false);
});
