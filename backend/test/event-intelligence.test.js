import test from "node:test";
import assert from "node:assert/strict";
import { fetchEventIntelligence } from "../functions/_lib/event-intelligence.js";

test("multi-source intelligence normalizes Forex Factory, Finnhub, CoinMarketCal and FinancialJuice", async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async url=>{
    const u=new URL(String(url));
    if(u.hostname==="nfs.faireconomy.media") return new Response(JSON.stringify([
      {title:"US CPI",country:"USD",impact:"High",date:"2026-12-04T13:30:00-05:00",forecast:"0.3%",previous:"0.2%"}
    ]),{status:200});
    if(u.hostname==="finnhub.io") return new Response(JSON.stringify({economicCalendar:[
      {id:2,event:"US CPI",country:"US",impact:"high",time:"2026-12-04T18:30:00Z",estimate:"0.3%",prev:"0.2%"}
    ]}),{status:200});
    if(u.hostname==="api.coinmarketcal.com") {
      assert.equal(u.pathname,"/v2/events");
      assert.equal(u.searchParams.get("limit"),"100");
      return new Response(JSON.stringify({data:[
        {id:"99",title:"Solana network upgrade",date:"2026-12-06T12:00:00Z",displayedDate:"06 Dec 2026",isEstimated:false,coins:[{slug:"solana",symbol:"sol",name:"Solana"}],impact:"High",url:"https://coinmarketcal.com/event/solana-upgrade"}
      ],meta:{cursor:null}}),{status:200});
    }
    if(u.hostname==="www.financialjuice.com") return new Response('<?xml version="1.0"?><rss><channel><item><title>FinancialJuice: Fed signals policy shift</title><link>https://example.test/fed</link><pubDate>Fri, 04 Dec 2026 18:00:00 GMT</pubDate><guid>fj-1</guid><description>Fed headline</description></item></channel></rss>',{status:200});
    throw new Error("unexpected provider "+u.hostname);
  };
  try {
    const result=await fetchEventIntelligence({FINNHUB_API_KEY:"test",COINMARKETCAL_API_KEY:"test"},new Date("2026-12-04T12:00:00Z"));
    assert.equal(result.economicEvents.status,"ok");
    assert.equal(result.economicEvents.events.length,1);
    assert.equal(result.economicEvents.events[0].importance,3);
    assert.equal(result.cryptoEvents.events[0].coins[0].symbol,"sol");
    assert.equal(result.financialNews.items[0].title,"Fed signals policy shift");
    assert.equal(result.providerHealth.forexFactory,"ok");
    assert.equal(result.providerHealth.finnhub,"ok");
    assert.equal(result.providerHealth.coinMarketCal,"ok");
    assert.equal(result.providerHealth.financialJuice,"ok");
  } finally { globalThis.fetch=original; }
});

test("missing API keys are explicit and do not fabricate crypto events", async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async url=>{
    const u=new URL(String(url));
    if(u.hostname==="nfs.faireconomy.media") return new Response(JSON.stringify([]),{status:200});
    if(u.hostname==="www.financialjuice.com") return new Response("<rss><channel></channel></rss>",{status:200});
    throw new Error("unexpected request "+u.hostname);
  };
  try {
    const result=await fetchEventIntelligence({},new Date("2026-12-04T12:00:00Z"));
    assert.equal(result.economicEvents.status,"ok");
    assert.equal(result.cryptoEvents.status,"not_configured");
    assert.equal(result.economicEvents.sources.finnhub,"not_configured");
    assert.deepEqual(result.cryptoEvents.events,[]);
    assert.equal(result.financialNews.status,"ok");
  } finally { globalThis.fetch=original; }
});
