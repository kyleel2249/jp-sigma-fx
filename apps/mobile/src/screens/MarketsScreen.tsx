import React,{useEffect,useState} from 'react';
import {Alert,Pressable,Text,TextInput,View} from 'react-native';
import {C} from '../theme';
import {s} from '../styles';
import {PressableScale} from '../ui';
import {Button,SectionTitle} from '../components';
import {LiveChart} from '../LiveChart';
import {findPosition,levelsForPosition,checkMove,priceString} from '../levels';
import {formatPrice} from '../chartMath';
import {OrderFlowPanel} from '../OrderFlowPanel';
import {wallLevels,type FlowResponse} from '../flow';
import type {AppCtx} from '../types';

export function MarketsScreen({ctx}:{ctx:AppCtx}){
 const{action,api,busy,chartInterval,chartPairs,chartSymbol,chartVenue,market,marketInstruments,marketSearch,marketSelected,marketVenue,positions,scrollRef,setChartInterval,setChartSymbol,setChartVenue,setMarketSearch,setMarketSelected,setMarketVenue,visibleMarkets,watchlist}=ctx;
 const[flow,setFlow]=useState<FlowResponse|null>(null);
 const[mt5Mode,setMt5Mode]=useState(false);
 const[mt5Provider,setMt5Provider]=useState<'METAAPI'|'SELF_HOSTED'>('METAAPI');
 const[mt5Symbol,setMt5Symbol]=useState('EURUSD');
 const[mt5Status,setMt5Status]=useState<any>(null);
 const[mt5Error,setMt5Error]=useState('');
 useEffect(()=>{
  if(!mt5Mode)return;
  let active=true;
  const refresh=async()=>{
   try{const result=await api('/v1/mt5/status?provider='+mt5Provider);if(active){setMt5Status(result);setMt5Error('')}}
   catch(e){if(active){setMt5Status(null);setMt5Error(e instanceof Error?e.message:'MT5 status unavailable')}}
  };
  void refresh();
  const timer=setInterval(()=>void refresh(),30_000);
  return()=>{active=false;clearInterval(timer)};
 },[api,mt5Provider,mt5Mode]);
 const pos=findPosition(positions,chartVenue,chartSymbol);
 const moveLevel=(key:'stop'|'tp',price:number)=>{
  if(!pos)return;
  const label=key==='stop'?'stop-loss':'take-profit',problem=checkMove(pos,key,price);
  if(problem){Alert.alert('Cannot move '+label,problem);return}
  Alert.alert('Move '+label+'?','Set the '+label+' for '+pos.symbol+' to '+formatPrice(price)+'? This is a Demo position.',[{text:'Cancel',style:'cancel'},{text:'Confirm',onPress:()=>void action(()=>api('/v1/demo/positions/'+pos.id+'/levels','PATCH',key==='stop'?{stopPrice:priceString(price)}:{takeProfitPrice:priceString(price)}))}]);
 };
 return <>
 <SectionTitle>LIVE CHART</SectionTitle>
 <View style={s.chartWrap}>
  <View style={{flexDirection:'row',gap:8,marginBottom:10}}>
   <Pressable onPress={()=>setMt5Mode(false)} style={{flex:1,padding:11,borderRadius:8,borderWidth:1,borderColor:!mt5Mode?C.primary:C.border,backgroundColor:!mt5Mode?C.selBg:'transparent'}}><Text style={{color:!mt5Mode?C.accent:C.muted,textAlign:'center',fontWeight:'800',fontSize:11}}>EXCHANGE FEEDS</Text></Pressable>
   <Pressable onPress={()=>setMt5Mode(true)} style={{flex:1,padding:11,borderRadius:8,borderWidth:1,borderColor:mt5Mode?C.primary:C.border,backgroundColor:mt5Mode?C.selBg:'transparent'}}><Text style={{color:mt5Mode?C.accent:C.muted,textAlign:'center',fontWeight:'800',fontSize:11}}>MT5 BROKER</Text></Pressable>
  </View>
  {mt5Mode?<View style={{gap:8,marginBottom:10}}>
   <View style={{flexDirection:'row',gap:8}}>
    {(['METAAPI','SELF_HOSTED'] as const).map(p=><Pressable key={p} onPress={()=>setMt5Provider(p)} style={{flex:1,padding:9,borderRadius:8,borderWidth:1,borderColor:mt5Provider===p?C.primary:C.border,backgroundColor:mt5Provider===p?C.selBg:'transparent'}}><Text style={{color:mt5Provider===p?C.accent:C.muted,textAlign:'center',fontWeight:'700',fontSize:10}}>{p==='METAAPI'?'METAAPI CLOUD':'SELF-HOSTED MT5'}</Text></Pressable>)}
   </View>
   <TextInput value={mt5Symbol} onChangeText={v=>setMt5Symbol(v.trim().toUpperCase())} placeholder="Broker symbol (e.g. EURUSD.a, XAUUSD)" placeholderTextColor={C.muted} autoCapitalize="characters" style={s.input}/>
   <Text style={s.muted}>{mt5Status?.connected?'MT5 CONNECTED · '+(mt5Status.account?.broker??'Broker')+' · '+(mt5Status.account?.server??'Server')+' · '+(mt5Status.account?.currency??'')+' '+String(mt5Status.account?.equity??''):mt5Error||mt5Status?.connectionError||'MT5 provider not connected or not configured'}</Text>
  </View>:<View style={s.chipRow}>{chartPairs.map(pr=>{const on=pr.venue===chartVenue&&pr.symbol===chartSymbol;return <PressableScale key={pr.venue+'-'+pr.symbol} accessibilityRole="button" accessibilityState={{selected:on}} onPress={()=>{setChartVenue(pr.venue);setChartSymbol(pr.symbol)}} style={[s.pairChip,on&&s.pairChipActive]}><Text style={[s.pairChipText,on&&{color:C.accent}]}>{pr.symbol.replace('USDT','')} · {pr.venue.slice(0,3)}</Text></PressableScale>})}</View>}
  <LiveChart feedSource={mt5Mode?'mt5':'exchange'} mt5Provider={mt5Provider} mt5Symbol={mt5Symbol} levels={mt5Mode?[]:[...levelsForPosition(pos),...wallLevels(flow,chartVenue,chartSymbol)]} onLevelChange={!mt5Mode&&pos?moveLevel:undefined} api={api} venue={chartVenue} symbol={mt5Mode?mt5Symbol:chartSymbol} interval={chartInterval} onIntervalChange={setChartInterval}/>
 </View>
 {!mt5Mode?<OrderFlowPanel ctx={ctx} onData={setFlow}/>:null}
 <SectionTitle>MARKET DATA & SERVICES</SectionTitle><View style={s.panel}><View style={s.row}><Text style={s.label}>Market provider</Text><Text style={s.status}>{market?.connected?'CONNECTED':market?.provider==='not_configured'?'NOT CONFIGURED':'STALE / OFFLINE'}</Text></View>{market?.feeds?.map(f=><View style={s.row} key={f.venue+'-'+f.symbol}><Text style={s.label}>{f.venue} · {f.symbol} PERPETUAL</Text><Text style={[s.status,f.status!=='FRESH'&&{color:C.red}]}>{f.status}</Text></View>)}<View style={s.row}><Text style={s.label}>Latest market snapshots</Text><Text style={s.status}>{String(market?.ticks?.length??0)}</Text></View><View style={s.row}><Text style={s.label}>API connection</Text><Text style={s.status}>AUTHENTICATED</Text></View></View>
 <SectionTitle>ALL PERPETUAL FUTURES MARKETS</SectionTitle><View style={s.panel}>
  <Text style={s.muted}>Synced active USDT-margined perpetual contracts from both exchanges. Search and select any pair, then add it to your market-data watchlist.</Text>
  <View style={{flexDirection:'row',gap:8,marginVertical:10}}>{(["BINANCE","BITGET"] as const).map(v=><Pressable key={v} onPress={()=>{setMarketVenue(v);setMarketSelected(null)}} style={{flex:1,padding:11,borderRadius:8,borderWidth:1,borderColor:marketVenue===v?C.primary:C.border,backgroundColor:marketVenue===v?C.selBg:'transparent'}}><Text style={{color:marketVenue===v?C.accent:C.muted,textAlign:'center',fontSize:11,fontWeight:'700'}}>{v}</Text></Pressable>)}</View>
  <TextInput value={marketSearch} onChangeText={setMarketSearch} placeholder="Search symbol or asset (e.g. ETH, SOL, XRP)" placeholderTextColor={C.muted} autoCapitalize="characters" style={s.input}/>
  <Text style={s.muted}>{marketInstruments.filter(i=>i.venue===marketVenue).length} contracts loaded · {marketInstruments.filter(i=>i.venue===marketVenue&&i.status===(marketVenue==='BINANCE'?'TRADING':'normal')).length} currently tradable</Text>
  {visibleMarkets.map(item=><Pressable key={item.venue+'-'+item.symbol} onPress={()=>{setMarketSelected(item);setChartVenue(item.venue);setChartSymbol(item.symbol);scrollRef.current?.scrollTo({y:0,animated:true})}} style={{paddingVertical:10,borderTopWidth:1,borderTopColor:C.border,flexDirection:'row',justifyContent:'space-between',alignItems:'center',backgroundColor:marketSelected?.venue===item.venue&&marketSelected?.symbol===item.symbol?C.panel:'transparent'}}>
   <View style={{flex:1}}><Text style={s.label}>{item.symbol}{watchlist.some(w=>w.venue===item.venue&&w.symbol===item.symbol)?' · WATCHING':''}</Text><Text style={s.muted}>{item.baseAsset}/USDT · step {item.quantityStep??'—'} · tick {item.priceTick??'—'}</Text></View><Text style={[s.status,item.status!==(marketVenue==='BINANCE'?'TRADING':'normal')&&{color:C.amber}]}>{item.status.toUpperCase()}</Text>
  </Pressable>)}
  {visibleMarkets.length===0?<Text style={s.muted}>No matching contracts. Try another search.</Text>:null}
  {marketSelected?<View style={{borderTopWidth:1,borderTopColor:C.border,paddingTop:10,marginTop:8}}><Text style={s.label}>SELECTED: {marketSelected.venue} · {marketSelected.symbol}</Text><Button title={busy?'SYNCING…':'ADD SELECTED PAIR TO WATCHLIST'} onPress={()=>void action(()=>api('/v1/market/watchlist','POST',{venue:marketSelected.venue,symbol:marketSelected.symbol,enabled:true}))} disabled={busy||watchlist.some(w=>w.venue===marketSelected.venue&&w.symbol===marketSelected.symbol)||watchlist.length>=3||marketSelected.status!==(marketSelected.venue==='BINANCE'?'TRADING':'normal')}/></View>:null}
  <Text style={[s.label,{marginTop:14}]}>ACTIVE WATCHLIST · {watchlist.length}/3</Text>
  {watchlist.map(item=><View key={item.venue+'-'+item.symbol} style={s.row}><View style={{flex:1}}><Text style={s.label}>{item.venue} · {item.symbol}</Text><Text style={s.muted}>Selected market feed</Text></View><Button title="REMOVE" danger disabled={busy} onPress={()=>void action(()=>api('/v1/market/watchlist','POST',{venue:item.venue,symbol:item.symbol,enabled:false}))}/></View>)}
  {watchlist.length===0?<Text style={s.muted}>No custom pairs selected. The original BTC, SOPH and XAUT feeds remain as defaults.</Text>:null}
  <Text style={s.muted}>Catalogue syncs automatically every six hours. Selected quote feeds update about every 30 seconds to protect the free-tier database. Selection does not place orders.</Text>
  </View>
 
 </>;
}
