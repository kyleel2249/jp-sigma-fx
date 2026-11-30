import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Text,View} from 'react-native';
import {C} from './theme';
import {s} from './styles';
import {Button,SectionTitle,NoticeTitle} from './components';
import {PressableScale} from './ui';
import {Sparkline} from './Sparkline';
import {formatPrice} from './chartMath';
import {fmtMoney,signColor} from './stats';
import {ageSeconds,canTrade,dirArrow,fmtNotional,gradeLabel,orderBody,scoreBar,type FlowResponse} from './flow';
import type {AppCtx} from './types';

const AUTO_MS=20_000;

function Bar({score,height=8}:{score:number;height?:number}){
  const b=scoreBar(score);
  return <View style={{height,borderRadius:height/2,backgroundColor:C.panelAlt,borderWidth:1,borderColor:C.border,overflow:'hidden'}}>
    <View style={{position:'absolute',left:'50%',top:0,bottom:0,width:1,backgroundColor:C.border}}/>
    <View style={{position:'absolute',top:0,bottom:0,left:`${b.left}%` as `${number}%`,width:`${b.width}%` as `${number}%`,backgroundColor:b.positive?C.green:C.red}}/>
  </View>;
}

/** Order-flow analysis for the pair selected on the chart: book imbalance, liquidity walls, volume delta,
 *  absorption/rejection and multi-timeframe trend, with a risk-sized plan checked against the server's risk engine. */
export function OrderFlowPanel({ctx,onData}:{ctx:AppCtx;onData?:(r:FlowResponse|null)=>void}){
  const{api,chartVenue,chartSymbol,action,busy:ctxBusy,global}=ctx;
  const[data,setData]=useState<FlowResponse|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState(''),[auto,setAuto]=useState(false),[,tick]=useState(0);
  const reqId=useRef(0);
  const load=useCallback(async()=>{
    const id=++reqId.current;
    setLoading(true);setError('');
    try{
      const r=await api('/v1/orderflow?venue='+chartVenue+'&symbol='+chartSymbol) as FlowResponse;
      if(id!==reqId.current)return; // a newer request (or pair change) superseded this one
      setData(r);onData?.(r);
    }catch(e){if(id===reqId.current)setError(e instanceof Error?e.message:'Analysis failed')}
    finally{if(id===reqId.current)setLoading(false)}
  },[api,chartVenue,chartSymbol,onData]);
  useEffect(()=>{reqId.current++;setData(null);onData?.(null);setError('')},[chartVenue,chartSymbol]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(!auto)return;void load();const t=setInterval(()=>void load(),AUTO_MS);return()=>clearInterval(t)},[auto,load]);
  useEffect(()=>{const t=setInterval(()=>tick(n=>n+1),5000);return()=>clearInterval(t)},[]);

  const a=data?.analysis;
  const blocked=global?.emergency_stop===true||global?.enabled===false;
  const tradeable=canTrade(data)&&!blocked;
  function place(){
    if(!data)return;
    const body=orderBody(data);
    if(!body||!data.order)return;
    Alert.alert(data.order.side+' '+data.symbol.replace('USDT','')+'?',
      'Order-flow '+gradeLabel(data.analysis.grade).toLowerCase()+' signal ('+data.analysis.composite.toFixed(0)+'). Size '+data.order.quantity.toFixed(4)+', risk about $'+data.order.riskAmount.toFixed(2)+'. The server re-checks every risk rule when the order is placed.',
      [{text:'Cancel',style:'cancel'},{text:'Place order',onPress:()=>void action(async()=>{await api('/v1/demo/orders','POST',body);await load()})}]);
  }
  const chip=(label:string,on:boolean,press:()=>void)=><PressableScale accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'600',fontSize:13}}>{label}</Text></PressableScale>;
  const line=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'600',fontSize:13}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>ORDER FLOW ANALYSIS</SectionTitle>
    <View style={s.panel}>
      <Text style={s.muted}>Reads the live order book and trade tape for {chartSymbol.replace('USDT','')} on {chartVenue}: book imbalance, liquidity walls, volume delta, absorption and rejection, with higher-timeframe trend as a filter. Decision support for the Demo account.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10,flexWrap:'wrap'}}>
        <View style={{flex:1,minWidth:150}}><Button title={loading?'Analyzing…':data?'Refresh Analysis':'Analyze Order Flow'} onPress={()=>void load()} disabled={loading}/></View>
        {chip(auto?'Auto refresh: on':'Auto refresh: off',auto,()=>setAuto(v=>!v))}
      </View>
      {error?<Text style={s.error}>{error}</Text>:null}
      {data&&data.errors.length?<Text style={[s.muted,{color:C.amber}]}>Some data could not be loaded: {data.errors.join('; ')}</Text>:null}
      {a?<>
        <View style={{marginTop:14,flexDirection:'row',alignItems:'flex-end',justifyContent:'space-between'}}>
          <View>
            <Text style={s.muted}>Composite score</Text>
            <Text style={{color:signColor(a.composite,C.green,C.red,C.text),fontSize:34,fontWeight:'700'}}>{a.composite>0?'+':''}{a.composite.toFixed(1)}</Text>
          </View>
          <View style={{alignItems:'flex-end'}}>
            <Text style={{color:a.ok?(a.side==='BUY'?C.green:C.red):C.muted,fontWeight:'700',fontSize:16}}>{a.ok?(a.side==='BUY'?'Long':'Short')+' · '+gradeLabel(a.grade):a.direction==='NEUTRAL'?'Neutral':'Lean '+(a.direction==='BULLISH'?'bullish':'bearish')+' · no trade'}</Text>
            <Text style={s.muted}>Updated {ageSeconds(data!.fetchedAt)}s ago</Text>
          </View>
        </View>
        <View style={{marginTop:8}}><Bar score={a.composite/100} height={10}/></View>

        <Text style={[s.sectionTitle,{marginTop:16}]}>Signal Gates</Text>
        {a.gates.map(g=><View key={g.name} style={{flexDirection:'row',gap:8,marginTop:4}}>
          <Text style={{color:g.ok?C.green:C.red,fontWeight:'700',width:16}}>{g.ok?'✓':'✗'}</Text>
          <Text style={{color:C.text2,fontSize:13,flex:1}}><Text style={{fontWeight:'600'}}>{g.name}: </Text>{g.detail}</Text>
        </View>)}

        <Text style={[s.sectionTitle,{marginTop:16}]}>What Is Driving It</Text>
        {a.components.map(c=><View key={c.key} style={{marginTop:8}}>
          <View style={{flexDirection:'row',justifyContent:'space-between'}}><Text style={{color:C.text2,fontSize:13,fontWeight:'600'}}>{c.label}</Text><Text style={s.muted}>weight {(c.weight*100).toFixed(0)}% · {c.score>0?'+':''}{c.score.toFixed(2)}</Text></View>
          <View style={{marginTop:4}}><Bar score={c.score}/></View>
          <Text style={s.muted}>{c.reasons.join(' · ')}</Text>
        </View>)}

        {a.walls.bids.length||a.walls.asks.length?<>
          <Text style={[s.sectionTitle,{marginTop:16}]}>Liquidity Walls</Text>
          {[...a.walls.asks.slice().reverse(),...a.walls.bids].map((w,i)=><View key={w.side+i} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}>
            <Text style={{color:w.side==='BID'?C.green:C.red,fontWeight:'600',fontSize:13}}>{w.side==='BID'?'Bid':'Ask'} wall {formatPrice(w.price)}</Text>
            <Text style={s.muted}>{w.multiple.toFixed(1)}x typical · {fmtNotional(w.notional)} · {w.distanceBps.toFixed(0)} bps {w.side==='BID'?'below':'above'}</Text>
          </View>)}
        </>:null}

        {a.delta?<>
          <Text style={[s.sectionTitle,{marginTop:16}]}>Volume Delta (5 min)</Text>
          {line('Aggressive buying',fmtNotional(a.delta.buyVol),C.green)}
          {line('Aggressive selling',fmtNotional(a.delta.sellVol),C.red)}
          {line('Net delta',(a.delta.delta>=0?'+':'')+fmtNotional(a.delta.delta)+' ('+(a.delta.ratio*100).toFixed(0)+'%)',signColor(a.delta.delta,C.green,C.red,C.text))}
          {line('Price change',(a.delta.priceChangeBps>=0?'+':'')+a.delta.priceChangeBps.toFixed(1)+' bps',signColor(a.delta.priceChangeBps,C.green,C.red,C.text))}
          <Text style={[s.muted,{marginTop:8}]}>Cumulative delta</Text>
          <Sparkline values={a.delta.cvd} baseline={0} color={a.delta.delta>=0?C.green:C.red} height={56}/>
        </>:null}

        {a.events.length?<>
          <Text style={[s.sectionTitle,{marginTop:16}]}>Absorption And Rejection</Text>
          {a.events.map((e,i)=><Text key={i} style={{color:C.text2,fontSize:13,marginTop:4}}><Text style={{color:e.side==='BUY'?C.green:C.red,fontWeight:'700'}}>{e.side==='BUY'?'Bullish ':'Bearish '}{e.kind==='ABSORPTION'?'absorption':'rejection'} ({(e.strength*100).toFixed(0)}%): </Text>{e.detail}</Text>)}
        </>:null}

        {a.mtf.perTf.length?<>
          <Text style={[s.sectionTitle,{marginTop:16}]}>Trend Across Timeframes</Text>
          <View style={{flexDirection:'row',gap:8,marginTop:6,flexWrap:'wrap'}}>
            {a.mtf.perTf.map(t=><View key={t.tf} style={{paddingVertical:6,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:C.border}}><Text style={{color:t.dir==='UP'?C.green:t.dir==='DOWN'?C.red:C.muted,fontWeight:'700',fontSize:13}}>{t.tf} {dirArrow(t.dir)}</Text></View>)}
          </View>
        </>:null}

        {a.plan?<>
          <Text style={[s.sectionTitle,{marginTop:16}]}>Trade Plan</Text>
          {a.plan.valid?<>
            {line('Side',a.plan.side==='BUY'?'Long':'Short',a.plan.side==='BUY'?C.green:C.red)}
            {line('Entry (market)',formatPrice(a.plan.entry))}
            {line('Stop-loss',formatPrice(a.plan.stop)+' ('+a.plan.stopDistanceBps.toFixed(0)+' bps)',C.red)}
            {line('Take-profit',formatPrice(a.plan.takeProfit),C.green)}
            {line('Reward / risk',a.plan.rewardRisk.toFixed(2)+' : 1')}
            {data!.order?line('Size (risk-based)',data!.order.quantity.toFixed(4)):null}
            {data!.order?line('Risk if stopped',fmtMoney(data!.order.riskAmount),C.red):null}
          </>:<Text style={[s.muted,{color:C.amber}]}>{a.plan.reason??'No valid plan'}</Text>}
        </>:null}

        {data!.riskPreview?<View style={[s.notice,{marginTop:14,marginBottom:0,borderLeftColor:data!.riskPreview.approved?C.green:C.red}]}>
          <NoticeTitle color={data!.riskPreview.approved?C.green:C.red}>{data!.riskPreview.approved?'Risk engine approves':'Risk engine blocks this trade'}</NoticeTitle>
          <Text style={s.muted}>{data!.riskPreview.approved?'A dry run through the same checks as a real order passed: limits, exposure, spread, data freshness and loss streak.':(data!.riskPreview.code??'')+(data!.riskPreview.reason?' · '+data!.riskPreview.reason:'')}</Text>
        </View>:null}
        {a.warnings.map(w=><Text key={w} style={[s.muted,{color:C.amber}]}>{w}</Text>)}
        {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
        <View style={{marginTop:12}}><Button title={ctxBusy?'Working…':'Place Demo Order'} onPress={place} disabled={ctxBusy||!tradeable}/></View>
        <Text style={[s.muted,{marginTop:8}]}>Enable the Order Flow agent on the Trade tab to have it act on these signals automatically. Order book depth cannot be backtested; the Trade tab backtest covers delta, rejection and trend.</Text>
      </>:null}
    </View>
  </View>;
}
