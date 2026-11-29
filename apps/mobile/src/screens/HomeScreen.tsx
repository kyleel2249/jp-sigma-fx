import React from 'react';
import {Alert,Animated,Pressable,Text,View} from 'react-native';
import {C} from '../theme';
import {s} from '../styles';
import {PressableScale} from '../ui';
import {Button,SectionTitle} from '../components';
import {LiveChart} from '../LiveChart';
import {SCALE,scaled,accountModeIsLive} from '../format';
import {formatPrice} from '../chartMath';
import {PerformancePanel} from '../PerformancePanel';
import {JournalPanel} from '../JournalPanel';
import {unrealizedPnl} from '../pnl';
import {fmtMoney,signColor} from '../stats';
import {titleCase} from '../text';
import type {AppCtx} from '../types';

export function HomeScreen({ctx}:{ctx:AppCtx}){
 const{action,api,busy,chartInterval,chartSymbol,chartVenue,controls,enabledStrategies,global,homeWatchPairs,liveStatus,market,positions,pulse,setActiveTab,setChartSymbol,setChartVenue,signOut,user}=ctx;
 const unrealized=unrealizedPnl(positions,market?.ticks??[]);
 return <>
 <View style={s.card}>
  <Text style={s.sectionTitle}>Account & Risk Telemetry</Text>
  <Text style={s.metricLine}>Equity: {fmtMoney(Number(controls?.account?.demo_equity_i??0)/SCALE)}</Text>
  <Text style={s.metricLine}>Available: {fmtMoney(Number(controls?.account?.demo_balance_i??0)/SCALE)}</Text>
  <Text style={s.metricLine}>Daily P&L: <Text style={{color:signColor(Number(controls?.account?.daily_realized_pnl_i??0),C.green,C.red,C.text2)}}>{fmtMoney(Number(controls?.account?.daily_realized_pnl_i??0)/SCALE)}</Text> | Unrealized: <Text style={{color:signColor(unrealized,C.green,C.red,C.text2)}}>{fmtMoney(unrealized)}</Text></Text>
  <Text style={s.metricLine}>Open positions: {positions.length}</Text>
  <View style={{marginTop:12}}><Button title={global?.emergency_stop?'Emergency Stop: ACTIVE (Blocks New Orders)':'Activate Emergency Stop'} danger={Boolean(global?.emergency_stop)} neutral={!global?.emergency_stop} disabled={busy||Boolean(global?.emergency_stop)} onPress={()=>{if(!global?.emergency_stop)Alert.alert('Activate emergency stop?','This immediately blocks new entries and disables strategy agents.',[{text:'Cancel',style:'cancel'},{text:'Activate',style:'destructive',onPress:()=>void action(()=>api('/v1/controls/emergency-stop','POST',{reason:'mobile_persistent_emergency_stop'}))}])}}/></View>
 </View>
 <View style={s.card}>
  <Text style={s.sectionTitle}>Trading Mode</Text>
  <Text style={s.metricLine}>DEMO · active, simulated fills. No exchange orders or real funds are involved.</Text>
  <View style={{marginTop:12}}><Button neutral title="Live trading: locked" onPress={()=>Alert.alert('Live trading locked','Real-money trading is unavailable in this release. Live stays locked until the platform demonstrates the required capital-protection and profitability record, completes exchange-wide exposure and reconciliation checks, and receives a separate explicit live-trading approval. Connecting an exchange or passing the performance review will not place or authorize real-money orders.')}/></View>
 </View>
 <View style={s.panel}>
  <Text style={s.sectionTitle}>Bot & Protection Status</Text>
  <View style={s.statusLine}><View style={s.statusLeft}><Animated.View style={[s.statusOrb,{opacity:pulse,backgroundColor:global?.emergency_stop?C.red:global?.enabled?C.green:C.amber}]}/><Text style={s.label}>Trading engine</Text></View><Text style={[s.status,{color:global?.emergency_stop?C.red:global?.enabled?C.green:C.amber}]}>{global?.emergency_stop?'EMERGENCY STOP':global?.enabled?'ENABLED':'PAUSED'}</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Capital protection</Text><Text style={[s.status,{color:global?.emergency_stop?C.red:C.green}]}>{global?.emergency_stop?'STOP ENGAGED':'EMERGENCY STOP READY'}</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Active strategies</Text><Text style={s.status}>{enabledStrategies} ENABLED</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Market data</Text><Text style={[s.status,{color:market?.connected?C.green:C.amber}]}>{market?.connected?'LIVE FEED CONNECTED':'FEED STALE / OFFLINE'}</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Live order execution</Text><Text style={[s.status,{color:C.amber}]}>LOCKED</Text></View>
  <Text style={s.muted}>{global?.emergency_stop?'New entries are blocked by the emergency stop.':global?.enabled?'Bot is enabled; demo execution remains subject to server-side risk checks.':'Bot is paused. Enable it from Trade when ready.'}</Text>
 </View>
 <View style={s.sectionRow}><SectionTitle>LIVE THREE-PAIR WATCHLIST</SectionTitle><Text style={s.sectionMeta}>{market?.connected?'STREAMING':'AWAITING FEED'}</Text></View>
 <View style={s.watchPanel}>
  {homeWatchPairs.map((pair,index)=>{const symbol=pair.symbol;const tick=market?.ticks?.find(t=>t.provider===pair.venue&&t.symbol===symbol);const value=tick?formatPrice(Number(tick.price_i)/SCALE):'—';const fresh=Boolean(tick&&Date.now()-Date.parse(tick.event_time)>=0&&Date.now()-Date.parse(tick.event_time)<=45000);return <PressableScale key={pair.venue+'-'+symbol} onPress={()=>{setChartVenue(pair.venue);setChartSymbol(symbol);setActiveTab('markets')}} style={s.watchRow}><View style={s.watchSymbol}><View style={[s.watchBadge,{backgroundColor:[C.neutral,C.neutral,C.neutral][index]}]}><Text style={s.watchBadgeText}>{['₿','S','Au'][index]}</Text></View><View style={{flex:1}}><Text style={s.label}>{symbol.replace('USDT','')} <Text style={s.watchQuote}>/ USDT PERP · {pair.venue}</Text></Text><Text style={s.muted}>{tick?'Market snapshot':'Market feed'} · {fresh?'FRESH':'WAITING FOR LIVE TICK'}</Text></View></View><View style={{alignItems:'flex-end'}}><Text style={s.watchPrice}>{value}</Text><Text style={[s.watchFresh,{color:fresh?C.green:C.amber}]}>{fresh?'● LIVE':'○ NO TICK'}</Text></View></PressableScale>})}
  <Pressable onPress={()=>setActiveTab('markets')} style={s.watchMore}><Text style={s.watchMoreText}>OPEN MARKETS & MANAGE WATCHLIST  →</Text></Pressable>
 </View>
 <View style={s.sectionRow}><SectionTitle>LIVE CHART</SectionTitle><Text style={s.sectionMeta}>{chartVenue} · {chartSymbol.replace('USDT','')} · TAP TO OPEN</Text></View>
 <View style={s.chartWrap}><LiveChart compact api={api} venue={chartVenue} symbol={chartSymbol} interval={chartInterval} onOpen={()=>setActiveTab('markets')}/></View>
 <SectionTitle>QUICK ACCESS</SectionTitle>
 <View style={s.quickGrid}>
  {[{title:'TRADE',sub:'Agents & execution',icon:'⇄',color:C.neutral,tab:'trade' as const},{title:'MARKETS',sub:'Pairs & live charts',icon:'◈',color:C.neutral,tab:'markets' as const},{title:'AI INSIGHTS',sub:'Research & analysis',icon:'✧',color:C.neutral,tab:'ai' as const},{title:'SAFETY',sub:'Risk & protection',icon:'⬡',color:C.neutral,tab:'safety' as const}].map(item=><PressableScale key={item.tab} accessibilityRole="button" onPress={()=>setActiveTab(item.tab)} style={[s.quickButton,{backgroundColor:item.color}]}><View style={s.quickButtonTop}><Text style={s.quickIcon}>{item.icon}</Text><Text style={s.quickArrow}>↗</Text></View><Text style={s.quickTitle}>{titleCase(item.title)}</Text><Text style={s.quickSub}>{item.sub}</Text></PressableScale>)}
 </View>
 <Button title={busy?'REFRESHING…':'REFRESH DASHBOARD'} onPress={()=>void action(async()=>{})} disabled={busy}/>
 <Pressable onPress={()=>void signOut()}><Text style={s.link}>Sign out · {user.email??user.uid}</Text></Pressable>
 <PerformancePanel api={api} openPositions={positions.length}/>
 <JournalPanel api={api} openPositions={positions.length}/>
 <Text style={s.footer}>JP SIGMA FX • v0.4.0 • DEMO-FIRST</Text>
 
 </>;
}
