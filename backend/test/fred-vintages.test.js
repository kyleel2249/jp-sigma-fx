import test from "node:test";
import assert from "node:assert/strict";
import { fetchFredVintageHistory } from "../functions/_lib/macro-news-intelligence.js";

test("FRED initial and revised observations are persisted as separate point-in-time vintages", async () => {
  const originalFetch=globalThis.fetch;
  const writes=[];
  const env={
    FRED_API_KEY:"test-key",
    LEDGER_DB:{
      prepare(sql){
        return {bind(...args){return {run:async()=>{writes.push({sql,args});return {success:true};}};}};
      }
    }
  };
  let requests=0;
  globalThis.fetch=async url=>{
    const u=new URL(String(url));
    assert.equal(u.hostname,"api.stlouisfed.org");
    assert.equal(u.pathname,"/fred/series/observations");
    const outputType=u.searchParams.get("output_type");
    assert.ok(outputType==="3"||outputType==="4");
    requests++;
    const observations=outputType==="4"
      ? [{date:"2026-10-01",value:"100",realtime_start:"2026-10-15",realtime_end:"9999-12-31"}]
      : [
          {date:"2026-10-01",value:"100",realtime_start:"2026-10-15",realtime_end:"2026-11-14"},
          {date:"2026-10-01",value:"101",realtime_start:"2026-11-15",realtime_end:"9999-12-31"}
        ];
    return new Response(JSON.stringify({observations}),{status:200,headers:{"content-type":"application/json"}});
  };
  try {
    const result=await fetchFredVintageHistory(env,new Date("2026-12-10T12:00:00Z"));
    assert.equal(result.status,"ok");
    assert.equal(result.seriesCount,10);
    assert.equal(result.rows,20);
    assert.equal(result.stored,20);
    assert.equal(requests,20);
    assert.equal(writes.length,1);
    const rows=JSON.parse(writes[0].args[0]);
    assert.equal(rows.length,20);
    const oneSeries=rows.filter(row=>row[1]==="fred"&&row[2].startsWith("US CPI (2026-10-01)"));
    assert.equal(oneSeries.length,2);
    assert.equal(oneSeries[0][5],Date.parse("2026-10-15T23:59:59.000Z"));
    assert.equal(oneSeries[0][6],Date.parse("2026-10-15T23:59:59.000Z"));
    assert.equal(oneSeries[1][5],Date.parse("2026-10-15T23:59:59.000Z"));
    assert.equal(oneSeries[1][6],Date.parse("2026-11-15T23:59:59.000Z"));
    assert.deepEqual(oneSeries.map(row=>row[7]).sort(),["100","101"]);
  } finally {
    globalThis.fetch=originalFetch;
  }
});
