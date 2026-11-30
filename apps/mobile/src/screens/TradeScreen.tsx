import React from 'react';
import {Alert,Switch,Text,View} from 'react-native';
import {C} from '../theme';
import {s} from '../styles';
import {Button,SectionTitle} from '../components';
import {trimScaled,accountModeIsLive} from '../format';
import {BacktestPanel} from '../BacktestPanel';
import {PerformancePanel} from '../PerformancePanel';
import {JournalPanel} from '../JournalPanel';
import {OrderTicket} from '../OrderTicket';
import type {AppCtx} from '../types';

export function TradeScreen({ctx}:{ctx:AppCtx}){
 const{action,agentCycle,api,busy,chartInterval,chartSymbol,chartVenue,controls,global,liveStatus,market,positions,setAgentCycle}=ctx;
 return <>
 <OrderTicket ctx={ctx}/>
 <SectionTitle>ACCOUNT MODE · DEMO & LIVE</SectionTitle><View style={s.panel}>
 <View style={s.row}><Text style={s.label}>DEMO</Text><Text style={s.status}>ACTIVE · SIMULATED ORDERS</Text></View>
 <View style={s.row}><Text style={s.label}>LIVE</Text><Text style={[s.status,{color:C.amber}]}>TESTNET SETUP · REAL ORDERS LOCKED</Text></View>
 <Text style={s.muted}>Demo remains available at all times. Live setup verifies an exchange account on testnet first. This release does not send real-money orders.</Text>
 <View style={{marginTop:8}}>
 {(liveStatus?.exchanges??[]).map(exchange=><View key={exchange.venue} style={{paddingVertical:10,borderTopWidth:1,borderTopColor:C.border}}>
  <View style={s.row}><Text style={s.label}>{exchange.venue} FUTURES</Text><Text style={[s.status,!exchange.connected&&{color:C.amber}]}>{exchange.connected?'TESTNET VERIFIED':exchange.credentialsConfigured?'NOT CONNECTED':'CREDENTIALS MISSING'}</Text></View>
  <Button title={busy?'PLEASE WAIT':exchange.connected?'DISCONNECT':'CONNECT TESTNET'} onPress={()=>void action(()=>api(exchange.connected?'/v1/live/disconnect':'/v1/live/connect','POST',{venue:exchange.venue}))} disabled={busy||!liveStatus?.ownerAllowed||(!exchange.credentialsConfigured&&!exchange.connected)} danger={exchange.connected}/>
  {exchange.connected?<><Text style={s.muted}>{exchange.testnetExecutionAuthorized?'TESTNET EXECUTION GATE AUTHORIZED · EXPIRES '+(exchange.testnetAuthorizationExpiresAt?new Date(exchange.testnetAuthorizationExpiresAt).toLocaleTimeString():'SOON'):'TESTNET EXECUTION GATE LOCKED'}</Text><Button title={exchange.testnetExecutionAuthorized?'REVOKE TESTNET AUTHORIZATION':'AUTHORIZE TESTNET EXECUTION'} onPress={()=>Alert.alert(exchange.testnetExecutionAuthorized?'Revoke testnet authorization?':'Authorize testnet execution?','This is a short-lived testnet-only permission. It does not enable real-money orders. Fresh sign-in may be required.',[{text:'Cancel',style:'cancel'},{text:exchange.testnetExecutionAuthorized?'Revoke':'Confirm',style:exchange.testnetExecutionAuthorized?'destructive':'default',onPress:()=>void action(()=>api(exchange.testnetExecutionAuthorized?'/v1/live/revoke-testnet':'/v1/live/authorize-testnet','POST',exchange.testnetExecutionAuthorized?{venue:exchange.venue}:{venue:exchange.venue,confirmation:'ENABLE TESTNET EXECUTION'}))}])} disabled={busy} danger={exchange.testnetExecutionAuthorized}/></>:null}
  {exchange.lastErrorCode?<Text style={s.muted}>Last connection issue: {exchange.lastErrorCode}</Text>:null}
 </View>)}
 </View>
 <Text style={s.muted}>{liveStatus?.note??'Live exchange connection is not yet configured.'}</Text>
 </View>
 <SectionTitle>DEMO AGENT ORCHESTRATION</SectionTitle><View style={s.panel}>
 <Text style={s.muted}>Run enabled deterministic agents against fresh market ticks. The strongest signal per exchange and pair is selected; demo orders still pass every server-side risk check.</Text>
 <Button title={busy?'RUNNING AGENTS…':'RUN DEMO AGENT CYCLE'} onPress={()=>void action(async()=>{const result=await api('/v1/agents/cycle','POST',{});setAgentCycle(result)})} disabled={busy||!global?.enabled||Boolean(global?.emergency_stop)||accountModeIsLive(liveStatus)}/>
 {agentCycle?<View style={{marginTop:8}}>
 <Text style={s.label}>CYCLE: {agentCycle.status.toUpperCase()}</Text>
 {agentCycle.reason?<Text style={s.muted}>{agentCycle.reason}</Text>:null}
 {(agentCycle.signals??[]).map((signal,i)=><Text key={signal.venue+signal.symbol+signal.strategy+i} style={s.muted}>{signal.venue} · {signal.symbol} · {signal.strategy.toUpperCase()} · {signal.side} · {(signal.confidence*100).toFixed(0)}%</Text>)}
 {(agentCycle.orders??[]).map((order,i)=><Text key={(order.venue??'')+(order.symbol??'')+i} style={s.muted}>{order.status.toUpperCase()} · {order.venue??'—'} · {order.symbol??'—'}{order.reason?' · '+order.reason:''}</Text>)}
 {agentCycle.note?<Text style={s.muted}>{agentCycle.note}</Text>:null}
 </View>:null}
 </View>
 <SectionTitle>PERSISTENT OPERATIONS CONTROL</SectionTitle><View style={s.panel}>
 <View style={s.control}><View style={s.copy}><Text style={s.label}>Activate all implemented agents</Text><Text style={s.muted}>Server-persisted global control</Text></View><Switch value={Boolean(global?.enabled)} disabled={busy||Boolean(global?.emergency_stop)} onValueChange={v=>void action(()=>api('/v1/controls/global','PUT',{enabled:v,reason:'mobile_global_switch'}))} trackColor={{true:C.primary}}/></View>
 <View style={s.control}><View style={s.copy}><Text style={s.label}>Emergency stop</Text><Text style={s.muted}>Disables new entries and all strategy agents</Text></View><Switch value={Boolean(global?.emergency_stop)} disabled={busy||Boolean(global?.emergency_stop)} onValueChange={v=>{if(v)Alert.alert('Activate emergency stop?','This will immediately block new entries.',[{text:'Cancel',style:'cancel'},{text:'Activate',style:'destructive',onPress:()=>void action(()=>api('/v1/controls/emergency-stop','POST',{reason:'mobile_emergency_stop'}))}])}} trackColor={{true:C.danger}}/></View>
 </View>
 <SectionTitle>STRATEGY AGENTS</SectionTitle><View style={s.panel}>{controls?.strategies?.map(st=><View key={st.strategy_id} style={s.control}><View style={s.copy}><Text style={s.label}>{st.strategy_id.toUpperCase().replace('-',' ')}</Text><Text style={s.muted}>{st.implemented?'Available':'Not yet implemented'}</Text></View><Switch value={st.enabled} disabled={!st.implemented||busy||Boolean(global?.emergency_stop)} onValueChange={v=>void action(()=>api('/v1/controls/strategies/'+st.strategy_id,'PUT',{enabled:v}))} trackColor={{true:C.primary}}/></View>)}</View>
 <SectionTitle>OPEN DEMO POSITIONS</SectionTitle><View style={s.panel}>{positions.length===0?<Text style={s.muted}>No open Demo positions.</Text>:positions.map(p=><View key={p.id} style={s.position}><View><Text style={s.label}>{p.symbol} · {p.side}</Text><Text style={s.muted}>Qty {trimScaled(p.quantity_i)} · Entry {trimScaled(p.entry_price_i)} · Stop {trimScaled(p.stop_price_i)}</Text></View><Button title="CLOSE" danger onPress={()=>void action(()=>api('/v1/demo/positions/'+p.id+'/close','POST',{}))} disabled={busy}/></View>)}</View>
 
 <BacktestPanel api={api} venue={chartVenue} symbol={chartSymbol} interval={chartInterval}/>
 <PerformancePanel api={api} openPositions={positions.length}/>
 <JournalPanel api={api} openPositions={positions.length}/>
 </>;
}
