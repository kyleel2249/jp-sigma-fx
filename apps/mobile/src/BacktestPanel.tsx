import React,{useState} from 'react';
import {Text,View} from 'react-native';
import {C} from './theme';
import {s} from './styles';
import {Button} from './components';
import {PressableScale} from './ui';
import {Sparkline} from './Sparkline';
import {fmtMoney,fmtPct,fmtRate,fmtRatio,signColor} from './stats';
import {DEFAULT_EMA,paramQuery,paramsValid,step,type EmaParams} from './backtestParams';
import type {Api} from './types';
import type {IntervalId,Venue} from './chartMath';

const STRATEGIES=['trend','momentum','volatility','scalping','ema_cross'] as const;
const LABEL:Record<string,string>={trend:'TREND',momentum:'MOMENTUM',volatility:'VOLATILITY',scalping:'SCALPING',ema_cross:'EMA CROSS'};
interface Result{strategy:string;bars:number;trades:number;winRate:number|null;profitFactor:number|null;returnPct:number;buyHoldPct:number;maxDrawdownPct:number;avgR:number|null;startEquity:number;endEquity:number;exposurePct:number;longestLosingStreak:number;equityCurve:number[];
  assumptions:{riskPct:number;feeBpsPerSide:number;slippageBps:number;maxHoldBars:number;entry:string;intrabar:string}}

export function BacktestPanel({api,venue,symbol,interval}:{api:Api;venue:Venue;symbol:string;interval:IntervalId}){
  const[strategy,setStrategy]=useState<typeof STRATEGIES[number]>('trend');
  const[ema,setEma]=useState<EmaParams>(DEFAULT_EMA),[busy,setBusy]=useState(false),[error,setError]=useState(''),[res,setRes]=useState<Result|null>(null),[ran,setRan]=useState('');
  async function run(){
    setBusy(true);setError('');
    try{
      const r=await api('/v1/backtest?venue='+venue+'&symbol='+symbol+'&interval='+interval+'&strategy='+strategy+(strategy==='ema_cross'?paramQuery(ema):'')) as {result:Result};
      setRes(r.result);setRan(symbol.replace('USDT','')+' · '+interval+' · '+LABEL[strategy]);
    }catch(e){setRes(null);setError(e instanceof Error?e.message:'Backtest failed')}finally{setBusy(false)}
  }
  const tile=(label:string,value:string,color:string=C.text)=><View style={{width:'31%',marginTop:10}} key={label}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'900',fontSize:15}}>{value}</Text></View>;
  return <View style={{marginTop:14}}>
    <Text style={s.section}>STRATEGY BACKTEST</Text>
    <View style={s.panel}>
      <Text style={s.muted}>Replays a strategy over recent public candles for {symbol.replace('USDT','')} ({interval}). Uses the pair and interval selected on the Markets chart.</Text>
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:8,marginVertical:10}}>
        {STRATEGIES.map(x=><PressableScale key={x} accessibilityRole="button" accessibilityState={{selected:strategy===x}} onPress={()=>setStrategy(x)} style={{paddingVertical:8,paddingHorizontal:14,borderRadius:8,borderWidth:1,borderColor:strategy===x?C.green:C.border,backgroundColor:strategy===x?'#12382F':'transparent'}}><Text style={{color:strategy===x?C.green:C.muted,fontWeight:'900',fontSize:11}}>{LABEL[x]}</Text></PressableScale>)}
      </View>
      {strategy==='ema_cross'?<View style={{marginBottom:10}}>
        {([['fast','FAST EMA',''],['slow','SLOW EMA',''],['sl','STOP-LOSS','%'],['tp','TAKE-PROFIT','%']] as const).map(([k,label,unit])=><View key={k} style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginTop:6}}>
          <Text style={s.muted}>{label}</Text>
          <View style={{flexDirection:'row',alignItems:'center',gap:10}}>
            <PressableScale accessibilityRole="button" accessibilityLabel={'Decrease '+label} onPress={()=>setEma(p=>step(p,k,-1))} style={{width:34,height:30,borderRadius:8,borderWidth:1,borderColor:C.border,alignItems:'center',justifyContent:'center'}}><Text style={{color:C.text,fontWeight:'900'}}>−</Text></PressableScale>
            <Text style={{color:C.text,fontWeight:'900',minWidth:54,textAlign:'center'}}>{ema[k]}{unit}</Text>
            <PressableScale accessibilityRole="button" accessibilityLabel={'Increase '+label} onPress={()=>setEma(p=>step(p,k,1))} style={{width:34,height:30,borderRadius:8,borderWidth:1,borderColor:C.border,alignItems:'center',justifyContent:'center'}}><Text style={{color:C.text,fontWeight:'900'}}>+</Text></PressableScale>
          </View>
        </View>)}
        <Text style={[s.muted,{marginTop:6}]}>Trades both directions: a fast cross above the slow EMA is a long, below is a short. Entry is the next candle open.</Text>
      </View>:null}
      <Button title={busy?'RUNNING…':'RUN BACKTEST'} onPress={()=>void run()} disabled={busy||(strategy==='ema_cross'&&!paramsValid(ema))}/>
      {error?<Text style={s.error}>{error}</Text>:null}
      {res?<View style={{marginTop:12}}>
        <Text style={{color:C.green,fontSize:10,fontWeight:'900',letterSpacing:1}}>{ran.toUpperCase()} · {res.bars} CANDLES</Text>
        <View style={{marginTop:8}}><Sparkline values={res.equityCurve} baseline={res.startEquity} color={res.returnPct>=0?C.green:C.red}/></View>
        <View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between'}}>
          {tile('RETURN',fmtPct(res.returnPct),signColor(res.returnPct,C.green,C.red,C.text))}
          {tile('BUY & HOLD',fmtPct(res.buyHoldPct),C.muted)}
          {tile('MAX DRAWDOWN',fmtPct(-res.maxDrawdownPct),C.amber)}
          {tile('TRADES',String(res.trades))}
          {tile('WIN RATE',fmtRate(res.winRate))}
          {tile('PROFIT FACTOR',fmtRatio(res.profitFactor))}
          {tile('AVG R',fmtRatio(res.avgR))}
          {tile('TIME IN MARKET',res.exposurePct.toFixed(0)+'%',C.muted)}
          {tile('LOSING STREAK',String(res.longestLosingStreak),C.amber)}
          {tile('END',fmtMoney(res.endEquity),signColor(res.endEquity-res.startEquity,C.green,C.red,C.text))}
        </View>
        {res.trades===0?<Text style={[s.muted,{marginTop:10}]}>This strategy produced no signals on this history.</Text>:null}
        <Text style={[s.muted,{marginTop:12}]}>Assumes {res.assumptions.riskPct}% risk per trade, {res.assumptions.feeBpsPerSide} bps fee per side, {res.assumptions.slippageBps} bp slippage, max hold {res.assumptions.maxHoldBars} candles. {res.assumptions.intrabar}. Drawdown is marked to market on every candle held. Simulated results do not predict future performance.</Text>
      </View>:null}
    </View>
  </View>;
}
