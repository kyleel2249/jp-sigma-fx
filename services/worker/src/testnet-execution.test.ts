import test from "node:test";
import assert from "node:assert/strict";
import {testnetBaseUrl,validateTestnetExecutionGate,makeClientOrderId} from "./testnet-execution.js";
const base={ownerAllowed:true,environment:"TESTNET"as const,venue:"BITGET"as const,credentialsConfigured:true,exchangeConnected:true,authorization:{authorized:true,environment:"TESTNET",expiresAt:"2027-01-01T00:00:00.000Z",revokedAt:null},tradingEnabled:true,emergencyStop:false,accountMode:"DEMO",nowMs:Date.parse("2026-12-01T00:00:00.000Z")};
test("Bitget testnet execution gate requires all independent approvals",()=>{
 assert.equal(validateTestnetExecutionGate(base).allowed,true);
 assert.equal(validateTestnetExecutionGate({...base,ownerAllowed:false}).allowed,false);
 assert.equal(validateTestnetExecutionGate({...base,environment:"PRODUCTION"}).allowed,false);
 assert.equal(validateTestnetExecutionGate({...base,exchangeConnected:false}).allowed,false);
 assert.equal(validateTestnetExecutionGate({...base,emergencyStop:true}).allowed,false);
});
test("testnet base URL is fixed to Bitget and production remains locked",()=>{
 assert.equal(testnetBaseUrl("BITGET","TESTNET"),"https://api.bitget.com");
 assert.throws(()=>testnetBaseUrl("BITGET","PRODUCTION"),/PRODUCTION_LOCKED/);
});
test("client order IDs are bounded and venue-scoped",()=>{
 const id=makeClientOrderId("uid:owner-123456789","BITGET","my-order-000001");
 assert.ok(id.length<=36);assert.ok(id.startsWith("JPSuidowner-1B"));
 assert.throws(()=>makeClientOrderId("","BITGET","short"),/INVALID_CLIENT_ORDER_ID/);
});
