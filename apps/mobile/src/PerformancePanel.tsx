import React,{useCallback,useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import Svg,{Rect} from 'react-native-svg';
import {SectionTitle} from './components';
import {C} from './theme';
import {sentenceCase} from './text';
import {s} from './styles';
import {Sparkline} from './Sparkline';
import {fmtMoney,fmtRate,fmtRatio,signColor} from './stats';
import type {Api} from './types';

interface Report{trades:number;wins:number;losses:number;winRate:number|null;netPnl:number;fees:number;profitFactor:number|null;avgWin:number|null;avgLoss:number|null;best:number|null;worst:number|null;maxDrawdown:number;
  equityCurve:number[];bySymbol:Array<{symbol:string;trades:number;pnl:number}>;byHour:Array<{hour:number;trades:number;pnl:number}>;byDay:Array<{day:string;pnl:number}>}

/** Real demo-ledger analytics. Reloads when the number of open positions changes (a trade opened or closed). */
export function PerformancePanel({api,openPositions}:{api:Api;openPositions:number}){
  const[report,setReport]=useState<Report|null>(null),[error,setError]=useState('');
  const load=useCallback(async()=>{try{const r=await api('/v1/analytics/performance') as {report:Report};setReport(r.report);setError('')}catch(e){setError(e instanceof Error?e.message:'Could not load performance')}},[api]);
  useEffect(()=>{void load()},[load,openPositions]);
  const tile=(label:string,value:string,color:string=C.text)=><View style={{width:'31%',marginTop:10}} key={label}><Text style={s.muted}>{sentenceCase(label)}</Text><Text style={{color,fontWeight:'700',fontSize:14}}>{value}</Text></View>;
  const maxSym=report?Math.max(1,...report.bySymbol.map(x=>Math.abs(x.pnl))):1;
  const maxHour=report?Math.max(1,...report.byHour.map(x=>Math.abs(x.pnl))):1;
  const hours=report?Array.from({length:24},(_,h)=>report.byHour.find(x=>x.hour===h)):[];
  return <View style={{marginTop:14}}>
    <SectionTitle>PERFORMANCE · DEMO LEDGER</SectionTitle>
    <View style={s.panel}>
      {error?<Text style={s.error}>{error}</Text>:null}
      {!report&&!error?<Text style={s.muted}>Loading…</Text>:null}
      {report&&report.trades===0?<Text style={s.muted}>No closed Demo trades yet. Results appear here after your first closed position.</Text>:null}
      {report&&report.trades>0?<>
        <Text style={s.muted}>NET P&L (after fees)</Text>
        <Text style={{color:signColor(report.netPnl,C.green,C.red,C.text),fontWeight:'700',fontSize:26}}>{fmtMoney(report.netPnl)}</Text>
        <Sparkline values={report.equityCurve} baseline={0} color={report.netPnl>=0?C.green:C.red}/>
        <View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between'}}>
          {tile('TRADES',String(report.trades))}{tile('WIN RATE',fmtRate(report.winRate))}{tile('PROFIT FACTOR',fmtRatio(report.profitFactor))}
          {tile('AVG WIN',fmtMoney(report.avgWin),C.green)}{tile('AVG LOSS',fmtMoney(report.avgLoss),C.red)}{tile('MAX DRAWDOWN',fmtMoney(-report.maxDrawdown),C.amber)}
          {tile('BEST',fmtMoney(report.best),C.green)}{tile('WORST',fmtMoney(report.worst),C.red)}{tile('FEES',fmtMoney(-report.fees),C.muted)}
        </View>
        <Text style={[s.muted,{marginTop:14}]}>BY PAIR</Text>
        {report.bySymbol.map(x=><View key={x.symbol} style={{marginTop:6}}>
          <View style={{flexDirection:'row',justifyContent:'space-between'}}><Text style={{color:C.text,fontSize:12,fontWeight:'800'}}>{x.symbol.replace('USDT','')} <Text style={s.muted}>· {x.trades} trade{x.trades===1?'':'s'}</Text></Text><Text style={{color:signColor(x.pnl,C.green,C.red,C.text),fontWeight:'700',fontSize:12}}>{fmtMoney(x.pnl)}</Text></View>
          <View style={{height:4,borderRadius:2,backgroundColor:C.border,marginTop:3}}><View style={{height:4,borderRadius:2,width:`${Math.max(2,Math.round(Math.abs(x.pnl)/maxSym*100))}%` as `${number}%`,backgroundColor:x.pnl>=0?C.green:C.red}}/></View>
        </View>)}
        <Text style={[s.muted,{marginTop:14}]}>BY HOUR (UTC)</Text>
        <Svg width="100%" height={52} viewBox="0 0 240 52" preserveAspectRatio="none">
          {hours.map((x,h)=>{const v=x?x.pnl:0,hh=Math.max(x?2:0,Math.abs(v)/maxHour*24);return <Rect key={h} x={h*10+1} y={v>=0?26-hh:26} width={8} height={hh} fill={v>=0?C.green:C.red} fillOpacity={x?0.9:0}/>})}
          <Rect x={0} y={25.5} width={240} height={1} fill={C.border}/>
        </Svg>
        <View style={{flexDirection:'row',justifyContent:'space-between'}}><Text style={s.muted}>00</Text><Text style={s.muted}>06</Text><Text style={s.muted}>12</Text><Text style={s.muted}>18</Text><Text style={s.muted}>23</Text></View>
      </>:null}
    </View>
  </View>;
}
