import React from 'react';
import {Alert,Animated,Pressable,Text,View} from 'react-native';
import {C} from '../theme';
import {s} from '../styles';
import {PressableScale} from '../ui';
import {Button} from '../components';
import {LiveChart} from '../LiveChart';
import {SCALE,scaled,accountModeIsLive} from '../format';
import {formatPrice} from '../chartMath';
import {PerformancePanel} from '../PerformancePanel';
import {JournalPanel} from '../JournalPanel';
import type {AppCtx} from '../types';

export function HomeScreen({ctx}:{ctx:AppCtx}){
 const{action,api,busy,chartInterval,chartSymbol,chartVenue,controls,enabledStrategies,global,homeWatchPairs,liveStatus,market,positions,pulse,setActiveTab,setChartSymbol,setChartVenue,signOut,user}=ctx;
 return <>
 <View style={s.homeHero}>
  <View style={s.heroGlowA}/><View style={s.heroGlowB}/>
  <View style={s.heroTop}><View style={{flex:1}}><Text style={s.eyebrow}>YOUR TRADING COMMAND CENTRE</Text><Text style={s.heroTitle}>Good trading starts with <Text style={{color:'#62E9C0'}}>control.</Text></Text></View><Animated.View style={[s.liveDot,{opacity:pulse}]}/></View>
  <Text style={s.heroSub}>Account overview · risk controls · live market pulse</Text>
  <View style={s.modeTrack}>
   <Pressable accessibilityRole="button" accessibilityState={{selected:!accountModeIsLive(liveStatus)}} onPress={()=>Alert.alert('Demo mode active','Demo trading uses simulated fills. No exchange orders or real funds are involved.')} style={[s.modeChoice,s.modeDemo]}><Text style={s.modeTitle}>◉  DEMO</Text><Text style={s.modeCaption}>ACTIVE · SIMULATED</Text></Pressable>
   <Pressable accessibilityRole="button" accessibilityState={{disabled:true}} onPress={()=>Alert.alert('Live trading locked','Real-money trading is unavailable in this release. Live stays locked until the platform demonstrates the required capital-protection and profitability record, completes exchange-wide exposure and reconciliation checks, and receives a separate explicit live-trading approval. Connecting an exchange or passing the performance review will not place or authorize real-money orders.')} style={s.modeChoice}><Text style={[s.modeTitle,{color:C.amber}]}>▣  LIVE <Text style={{fontSize:9}}>🔒</Text></Text><Text style={s.modeCaption}>LOCKED · REQUIREMENTS</Text></Pressable>
  </View>
  <Text style={s.heroFoot}>Live is a locked status only. This selector cannot enable real-money orders.</Text>
 </View>
 <Text style={s.section}>ACCOUNT OVERVIEW</Text>
 <View style={s.grid}>
  <View style={[s.metric,s.metricAccent]}><Text style={s.muted}>Account equity</Text><Text style={s.value}>{scaled(controls?.account?.demo_equity_i)}</Text><Text style={s.metricHint}>DEMO · QUOTE CURRENCY</Text></View>
  <View style={[s.metric,s.metricAccentTeal]}><Text style={s.muted}>Demo balance</Text><Text style={s.value}>{scaled(controls?.account?.demo_balance_i)}</Text><Text style={s.metricHint}>AVAILABLE ACCOUNT VALUE</Text></View>
  <View style={[s.metric,s.metricAccentPurple]}><Text style={s.muted}>Today's net P&L</Text><Text style={[s.value,{color:Number(controls?.account?.daily_realized_pnl_i??0)>=0?C.green:C.red}]}>{controls?.account?scaled(controls.account.daily_realized_pnl_i):'0.00'}</Text><Text style={s.metricHint}>REALIZED · NET</Text></View>
  <View style={[s.metric,s.metricAccentGold]}><Text style={s.muted}>Open positions</Text><Text style={s.value}>{String(positions.length)}</Text><Text style={s.metricHint}>CURRENT DEMO POSITIONS</Text></View>
 </View>
 <View style={s.panel}>
  <Text style={s.panelHeading}>BOT & PROTECTION STATUS</Text>
  <View style={s.statusLine}><View style={s.statusLeft}><Animated.View style={[s.statusOrb,{opacity:pulse,backgroundColor:global?.emergency_stop?C.red:global?.enabled?C.green:C.amber}]}/><Text style={s.label}>Trading engine</Text></View><Text style={[s.status,{color:global?.emergency_stop?C.red:global?.enabled?C.green:C.amber}]}>{global?.emergency_stop?'EMERGENCY STOP':global?.enabled?'ENABLED':'PAUSED'}</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Capital protection</Text><Text style={[s.status,{color:global?.emergency_stop?C.red:C.green}]}>{global?.emergency_stop?'STOP ENGAGED':'EMERGENCY STOP READY'}</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Active strategies</Text><Text style={s.status}>{enabledStrategies} ENABLED</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Market data</Text><Text style={[s.status,{color:market?.connected?C.green:C.amber}]}>{market?.connected?'LIVE FEED CONNECTED':'FEED STALE / OFFLINE'}</Text></View>
  <View style={s.statusLine}><Text style={s.label}>Live order execution</Text><Text style={[s.status,{color:C.amber}]}>LOCKED</Text></View>
  <Text style={s.muted}>{global?.emergency_stop?'New entries are blocked by the emergency stop.':global?.enabled?'Bot is enabled; demo execution remains subject to server-side risk checks.':'Bot is paused. Enable it from Trade when ready.'}</Text>
 </View>
 <View style={s.sectionRow}><Text style={s.section}>LIVE THREE-PAIR WATCHLIST</Text><Text style={s.sectionMeta}>{market?.connected?'STREAMING':'AWAITING FEED'}</Text></View>
 <View style={s.watchPanel}>
  {homeWatchPairs.map((pair,index)=>{const symbol=pair.symbol;const tick=market?.ticks?.find(t=>t.provider===pair.venue&&t.symbol===symbol);const value=tick?formatPrice(Number(tick.price_i)/SCALE):'—';const fresh=Boolean(tick&&Date.now()-Date.parse(tick.event_time)>=0&&Date.now()-Date.parse(tick.event_time)<=45000);return <PressableScale key={pair.venue+'-'+symbol} onPress={()=>{setChartVenue(pair.venue);setChartSymbol(symbol);setActiveTab('markets')}} style={s.watchRow}><View style={s.watchSymbol}><View style={[s.watchBadge,{backgroundColor:['#183A58','#17483D','#4A355A'][index]}]}><Text style={s.watchBadgeText}>{['₿','S','Au'][index]}</Text></View><View style={{flex:1}}><Text style={s.label}>{symbol.replace('USDT','')} <Text style={s.watchQuote}>/ USDT PERP · {pair.venue}</Text></Text><Text style={s.muted}>{tick?'Market snapshot':'Market feed'} · {fresh?'FRESH':'WAITING FOR LIVE TICK'}</Text></View></View><View style={{alignItems:'flex-end'}}><Text style={s.watchPrice}>{value}</Text><Text style={[s.watchFresh,{color:fresh?C.green:C.amber}]}>{fresh?'● LIVE':'○ NO TICK'}</Text></View></PressableScale>})}
  <Pressable onPress={()=>setActiveTab('markets')} style={s.watchMore}><Text style={s.watchMoreText}>OPEN MARKETS & MANAGE WATCHLIST  →</Text></Pressable>
 </View>
 <View style={s.sectionRow}><Text style={s.section}>LIVE CHART</Text><Text style={s.sectionMeta}>{chartVenue} · {chartSymbol.replace('USDT','')} · TAP TO OPEN</Text></View>
 <View style={s.chartWrap}><LiveChart compact api={api} venue={chartVenue} symbol={chartSymbol} interval={chartInterval} onOpen={()=>setActiveTab('markets')}/></View>
 <Text style={s.section}>QUICK ACCESS</Text>
 <View style={s.quickGrid}>
  {[{title:'TRADE',sub:'Agents & execution',icon:'⇄',color:'#2455A6',tab:'trade' as const},{title:'MARKETS',sub:'Pairs & live charts',icon:'◈',color:'#087C70',tab:'markets' as const},{title:'AI INSIGHTS',sub:'Research & analysis',icon:'✧',color:'#6844A5',tab:'ai' as const},{title:'SAFETY',sub:'Risk & protection',icon:'⬡',color:'#A45A25',tab:'safety' as const}].map(item=><PressableScale key={item.tab} accessibilityRole="button" onPress={()=>setActiveTab(item.tab)} style={[s.quickButton,{backgroundColor:item.color}]}><View style={s.quickButtonTop}><Text style={s.quickIcon}>{item.icon}</Text><Text style={s.quickArrow}>↗</Text></View><Text style={s.quickTitle}>{item.title}</Text><Text style={s.quickSub}>{item.sub}</Text></PressableScale>)}
 </View>
 <Button title={busy?'REFRESHING…':'REFRESH DASHBOARD'} onPress={()=>void action(async()=>{})} disabled={busy}/>
 <Pressable onPress={()=>void signOut()}><Text style={s.link}>Sign out · {user.email??user.uid}</Text></Pressable>
 <PerformancePanel api={api} openPositions={positions.length}/>
 <JournalPanel api={api} openPositions={positions.length}/>
 <Text style={s.footer}>JP SIGMA FX • v0.4.0 • DEMO-FIRST</Text>
 
 </>;
}
