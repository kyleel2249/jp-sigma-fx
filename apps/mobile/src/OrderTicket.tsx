import React,{useMemo,useState} from 'react';
import {Alert,Text,TextInput,View} from 'react-native';
import {C} from './theme';
import {s} from './styles';
import {Button,SectionTitle} from './components';
import {PressableScale} from './ui';
import {formatPrice} from './chartMath';
import {checkTicket,newClientOrderId,priceStringForOrder,qtyString,type Side} from './orderMath';
import type {AppCtx} from './types';

const SCALE=1e10,MAX_TICK_AGE_MS=45_000;
const STOP_PCTS=[0.5,1,2],R_MULTIPLES=[1.5,2,3],RISKS=[0.1,0.25,0.5];

/** Manual demo order ticket: risk-based sizing, live reward/risk and the same server-side risk checks as agent orders. */
export function OrderTicket({ctx}:{ctx:AppCtx}){
  const{chartVenue,chartSymbol,market,controls,marketInstruments,action,api,busy,global}=ctx;
  const[side,setSide]=useState<Side>('BUY'),[stopText,setStopText]=useState(''),[tpText,setTpText]=useState(''),[riskPct,setRiskPct]=useState(0.25),[allocationText,setAllocationText]=useState('10'),[startingEquityText,setStartingEquityText]=useState(String(((controls?.account?.demo_starting_equity_i??controls?.account?.demo_equity_i??100000000000000)/SCALE))),[savingEquity,setSavingEquity]=useState(false);
  const tick=market?.ticks.find(t=>t.provider===chartVenue&&t.symbol===chartSymbol);
  const entry=tick&&tick.ageMs<=MAX_TICK_AGE_MS?tick.price_i/SCALE:0;
  const equity=(controls?.account?.demo_equity_i??0)/SCALE;
  const limitBps=Number(controls?.risk?.max_risk_per_trade_bps??50);
  const maxRisk=Number.isFinite(limitBps)&&limitBps>0?limitBps/100:0.5;
  const instrument=marketInstruments.find(i=>i.venue===chartVenue&&i.symbol===chartSymbol);
  const step=Number(instrument?.quantityStep??0)||0;
  const stop=Number(stopText),tp=tpText.trim()===''?null:Number(tpText);
  const allocation=Number(allocationText);
  const check=useMemo(()=>checkTicket({side,entry,stop:Number.isFinite(stop)?stop:0,target:tp!==null&&Number.isFinite(tp)?tp:tp===null?null:0,equity,riskPct:Math.min(riskPct,maxRisk),maxNotional:allocation},step),[side,entry,stop,tp,equity,riskPct,maxRisk,step,allocation]);
  const blocked=global?.emergency_stop===true||global?.enabled===false;
  const dir=side==='BUY'?-1:1;
  const setStopPct=(p:number)=>{if(entry>0)setStopText(priceStringForOrder(entry*(1+dir*p/100)))};
  const setTpR=(r:number)=>{const d=Math.abs(entry-stop);if(entry>0&&stop>0&&d>0&&(side==='BUY'?stop<entry:stop>entry))setTpText(priceStringForOrder(entry+(side==='BUY'?1:-1)*d*r))};

  function submit(){
    if(!check.ok||entry<=0||!Number.isFinite(allocation)||allocation<1)return;
    const qty=qtyString(check.quantity);
    Alert.alert(side+' '+chartSymbol.replace('USDT','')+'?',
      'Demo market order · size '+qty+' · risk $'+check.riskAmount.toFixed(2)+' ('+Math.min(riskPct,maxRisk)+'% of equity)'+(check.rewardRisk?' · reward/risk '+check.rewardRisk.toFixed(2):'')+'. The server re-checks risk, spread and data freshness before filling.',
      [{text:'Cancel',style:'cancel'},{text:'Place order',onPress:()=>void action(async()=>{
        await api('/v1/demo/orders','POST',{clientOrderId:newClientOrderId(chartSymbol),venue:chartVenue,symbol:chartSymbol,side,quantity:qty,allocationUsd:allocation.toFixed(2),stopPrice:priceStringForOrder(stop),...(tp!==null?{takeProfit:priceStringForOrder(tp)}:{})});
        setStopText('');setTpText('');
      })}]);
  }
  const saveStartingEquity=async()=>{const value=Number(startingEquityText);if(!Number.isFinite(value)||value<1||value>1000000){Alert.alert('Invalid demo equity','Choose an amount from $1 to $1,000,000.');return;}setSavingEquity(true);try{await api('/v1/account/demo-settings','POST',{startingEquity:value.toFixed(2)});Alert.alert('Demo equity updated','Your simulated balance, equity and peak equity are now <PressableScale key={key} accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'700',fontSize:11}}>{label}</Text></PressableScale>;
  const row=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'800',fontSize:12}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>MANUAL DEMO ORDER</SectionTitle>
    <View style={s.panel}>\n      <Text style={{color:C.text,fontWeight:"700",fontSize:13}}>SIMULATED STARTING EQUITY</Text>\n      <Text style={s.muted}>Demo only · $1–$1,000,000. Close all demo positions before resetting.</Text>\n      <TextInput value={startingEquityText} onChangeText={setStartingEquityText} keyboardType="decimal-pad" placeholder="Starting equity (USD)" placeholderTextColor={C.muted} accessibilityLabel="Demo starting equity in USD" style={s.input}/>\n      <View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}>{[1,10,50,100,500,1000,10000].map(v=>chip("$"+v,Number(startingEquityText)===v,()=>setStartingEquityText(String(v)),"eq"+v))}</View>\n      <View style={{marginTop:8}}><Button title={savingEquity?"SAVING…":"SET DEMO STARTING EQUITY"} onPress={()=>void saveStartingEquity()} disabled={savingEquity||busy}/></View>\n      <View style={{borderTopWidth:1,borderColor:C.border,marginTop:12,paddingTop:10}}/>
      <Text style={{color:C.text,fontWeight:'700',fontSize:14}}>{chartSymbol.replace('USDT','')} / USDT · {chartVenue}</Text>
      <Text style={s.muted}>{entry>0?'Market reference '+formatPrice(entry):'No fresh price for this pair yet. Open it on the Markets tab so the feed starts.'} · change the pair on the Markets chart.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10}}>
        {chip('BUY / LONG',side==='BUY',()=>setSide('BUY'),'b')}{chip('SELL / SHORT',side==='SELL',()=>setSide('SELL'),'s')}
      </View>
      <Text style={[s.muted,{marginTop:12}]}>STOP-LOSS</Text>
      <TextInput value={stopText} onChangeText={setStopText} keyboardType="decimal-pad" placeholder="Stop price" placeholderTextColor={C.muted} accessibilityLabel="Stop-loss price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{STOP_PCTS.map(p=>chip(p+'% away',false,()=>setStopPct(p),'sp'+p))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TAKE-PROFIT (optional)</Text>
      <TextInput value={tpText} onChangeText={setTpText} keyboardType="decimal-pad" placeholder="Take-profit price" placeholderTextColor={C.muted} accessibilityLabel="Take-profit price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{R_MULTIPLES.map(r=>chip(r+'R',false,()=>setTpR(r),'r'+r))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TRADE ALLOCATION (USD)</Text>
      <TextInput value={allocationText} onChangeText={setAllocationText} keyboardType="decimal-pad" placeholder="Amount from $1" placeholderTextColor={C.muted} accessibilityLabel="Per-trade allocation in USD" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{[1,5,10,25,50,100,250,500].map(v=>chip('
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional / allocation',check.quantity>0?'
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+value.toFixed(2)+'. Live broker equity is unchanged.');}catch(error){Alert.alert('Could not update equity',error instanceof Error?error.message:'Please try again.');}finally{setSavingEquity(false);}};
  const chip=(label:string,on:boolean,press:()=>void,key:string)=><PressableScale key={key} accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'700',fontSize:11}}>{label}</Text></PressableScale>;
  const row=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'800',fontSize:12}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>MANUAL DEMO ORDER</SectionTitle>
    <View style={s.panel}>
      <Text style={{color:C.text,fontWeight:'700',fontSize:14}}>{chartSymbol.replace('USDT','')} / USDT · {chartVenue}</Text>
      <Text style={s.muted}>{entry>0?'Market reference '+formatPrice(entry):'No fresh price for this pair yet. Open it on the Markets tab so the feed starts.'} · change the pair on the Markets chart.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10}}>
        {chip('BUY / LONG',side==='BUY',()=>setSide('BUY'),'b')}{chip('SELL / SHORT',side==='SELL',()=>setSide('SELL'),'s')}
      </View>
      <Text style={[s.muted,{marginTop:12}]}>STOP-LOSS</Text>
      <TextInput value={stopText} onChangeText={setStopText} keyboardType="decimal-pad" placeholder="Stop price" placeholderTextColor={C.muted} accessibilityLabel="Stop-loss price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{STOP_PCTS.map(p=>chip(p+'% away',false,()=>setStopPct(p),'sp'+p))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TAKE-PROFIT (optional)</Text>
      <TextInput value={tpText} onChangeText={setTpText} keyboardType="decimal-pad" placeholder="Take-profit price" placeholderTextColor={C.muted} accessibilityLabel="Take-profit price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{R_MULTIPLES.map(r=>chip(r+'R',false,()=>setTpR(r),'r'+r))}</View>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+v,Number(allocationText)===v,()=>setAllocationText(String(v)),'alloc'+v))}</View>
      <Text style={s.muted}>Allocation caps notional; risk sizing and server-side limits still apply. Some markets require more than $1 minimum size.</Text>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+value.toFixed(2)+'. Live broker equity is unchanged.');}catch(error){Alert.alert('Could not update equity',error instanceof Error?error.message:'Please try again.');}finally{setSavingEquity(false);}};
  const chip=(label:string,on:boolean,press:()=>void,key:string)=><PressableScale key={key} accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'700',fontSize:11}}>{label}</Text></PressableScale>;
  const row=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'800',fontSize:12}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>MANUAL DEMO ORDER</SectionTitle>
    <View style={s.panel}>
      <Text style={{color:C.text,fontWeight:'700',fontSize:14}}>{chartSymbol.replace('USDT','')} / USDT · {chartVenue}</Text>
      <Text style={s.muted}>{entry>0?'Market reference '+formatPrice(entry):'No fresh price for this pair yet. Open it on the Markets tab so the feed starts.'} · change the pair on the Markets chart.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10}}>
        {chip('BUY / LONG',side==='BUY',()=>setSide('BUY'),'b')}{chip('SELL / SHORT',side==='SELL',()=>setSide('SELL'),'s')}
      </View>
      <Text style={[s.muted,{marginTop:12}]}>STOP-LOSS</Text>
      <TextInput value={stopText} onChangeText={setStopText} keyboardType="decimal-pad" placeholder="Stop price" placeholderTextColor={C.muted} accessibilityLabel="Stop-loss price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{STOP_PCTS.map(p=>chip(p+'% away',false,()=>setStopPct(p),'sp'+p))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TAKE-PROFIT (optional)</Text>
      <TextInput value={tpText} onChangeText={setTpText} keyboardType="decimal-pad" placeholder="Take-profit price" placeholderTextColor={C.muted} accessibilityLabel="Take-profit price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{R_MULTIPLES.map(r=>chip(r+'R',false,()=>setTpR(r),'r'+r))}</View>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+check.notional.toFixed(2)+' / 
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+value.toFixed(2)+'. Live broker equity is unchanged.');}catch(error){Alert.alert('Could not update equity',error instanceof Error?error.message:'Please try again.');}finally{setSavingEquity(false);}};
  const chip=(label:string,on:boolean,press:()=>void,key:string)=><PressableScale key={key} accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'700',fontSize:11}}>{label}</Text></PressableScale>;
  const row=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'800',fontSize:12}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>MANUAL DEMO ORDER</SectionTitle>
    <View style={s.panel}>
      <Text style={{color:C.text,fontWeight:'700',fontSize:14}}>{chartSymbol.replace('USDT','')} / USDT · {chartVenue}</Text>
      <Text style={s.muted}>{entry>0?'Market reference '+formatPrice(entry):'No fresh price for this pair yet. Open it on the Markets tab so the feed starts.'} · change the pair on the Markets chart.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10}}>
        {chip('BUY / LONG',side==='BUY',()=>setSide('BUY'),'b')}{chip('SELL / SHORT',side==='SELL',()=>setSide('SELL'),'s')}
      </View>
      <Text style={[s.muted,{marginTop:12}]}>STOP-LOSS</Text>
      <TextInput value={stopText} onChangeText={setStopText} keyboardType="decimal-pad" placeholder="Stop price" placeholderTextColor={C.muted} accessibilityLabel="Stop-loss price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{STOP_PCTS.map(p=>chip(p+'% away',false,()=>setStopPct(p),'sp'+p))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TAKE-PROFIT (optional)</Text>
      <TextInput value={tpText} onChangeText={setTpText} keyboardType="decimal-pad" placeholder="Take-profit price" placeholderTextColor={C.muted} accessibilityLabel="Take-profit price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{R_MULTIPLES.map(r=>chip(r+'R',false,()=>setTpR(r),'r'+r))}</View>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+v,Number(allocationText)===v,()=>setAllocationText(String(v)),'alloc'+v))}</View>
      <Text style={s.muted}>Allocation caps notional; risk sizing and server-side limits still apply. Some markets require more than $1 minimum size.</Text>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+value.toFixed(2)+'. Live broker equity is unchanged.');}catch(error){Alert.alert('Could not update equity',error instanceof Error?error.message:'Please try again.');}finally{setSavingEquity(false);}};
  const chip=(label:string,on:boolean,press:()=>void,key:string)=><PressableScale key={key} accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'700',fontSize:11}}>{label}</Text></PressableScale>;
  const row=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'800',fontSize:12}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>MANUAL DEMO ORDER</SectionTitle>
    <View style={s.panel}>
      <Text style={{color:C.text,fontWeight:'700',fontSize:14}}>{chartSymbol.replace('USDT','')} / USDT · {chartVenue}</Text>
      <Text style={s.muted}>{entry>0?'Market reference '+formatPrice(entry):'No fresh price for this pair yet. Open it on the Markets tab so the feed starts.'} · change the pair on the Markets chart.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10}}>
        {chip('BUY / LONG',side==='BUY',()=>setSide('BUY'),'b')}{chip('SELL / SHORT',side==='SELL',()=>setSide('SELL'),'s')}
      </View>
      <Text style={[s.muted,{marginTop:12}]}>STOP-LOSS</Text>
      <TextInput value={stopText} onChangeText={setStopText} keyboardType="decimal-pad" placeholder="Stop price" placeholderTextColor={C.muted} accessibilityLabel="Stop-loss price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{STOP_PCTS.map(p=>chip(p+'% away',false,()=>setStopPct(p),'sp'+p))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TAKE-PROFIT (optional)</Text>
      <TextInput value={tpText} onChangeText={setTpText} keyboardType="decimal-pad" placeholder="Take-profit price" placeholderTextColor={C.muted} accessibilityLabel="Take-profit price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{R_MULTIPLES.map(r=>chip(r+'R',false,()=>setTpR(r),'r'+r))}</View>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+allocation.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+value.toFixed(2)+'. Live broker equity is unchanged.');}catch(error){Alert.alert('Could not update equity',error instanceof Error?error.message:'Please try again.');}finally{setSavingEquity(false);}};
  const chip=(label:string,on:boolean,press:()=>void,key:string)=><PressableScale key={key} accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'700',fontSize:11}}>{label}</Text></PressableScale>;
  const row=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'800',fontSize:12}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>MANUAL DEMO ORDER</SectionTitle>
    <View style={s.panel}>
      <Text style={{color:C.text,fontWeight:'700',fontSize:14}}>{chartSymbol.replace('USDT','')} / USDT · {chartVenue}</Text>
      <Text style={s.muted}>{entry>0?'Market reference '+formatPrice(entry):'No fresh price for this pair yet. Open it on the Markets tab so the feed starts.'} · change the pair on the Markets chart.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10}}>
        {chip('BUY / LONG',side==='BUY',()=>setSide('BUY'),'b')}{chip('SELL / SHORT',side==='SELL',()=>setSide('SELL'),'s')}
      </View>
      <Text style={[s.muted,{marginTop:12}]}>STOP-LOSS</Text>
      <TextInput value={stopText} onChangeText={setStopText} keyboardType="decimal-pad" placeholder="Stop price" placeholderTextColor={C.muted} accessibilityLabel="Stop-loss price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{STOP_PCTS.map(p=>chip(p+'% away',false,()=>setStopPct(p),'sp'+p))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TAKE-PROFIT (optional)</Text>
      <TextInput value={tpText} onChangeText={setTpText} keyboardType="decimal-pad" placeholder="Take-profit price" placeholderTextColor={C.muted} accessibilityLabel="Take-profit price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{R_MULTIPLES.map(r=>chip(r+'R',false,()=>setTpR(r),'r'+r))}</View>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+v,Number(allocationText)===v,()=>setAllocationText(String(v)),'alloc'+v))}</View>
      <Text style={s.muted}>Allocation caps notional; risk sizing and server-side limits still apply. Some markets require more than $1 minimum size.</Text>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
+value.toFixed(2)+'. Live broker equity is unchanged.');}catch(error){Alert.alert('Could not update equity',error instanceof Error?error.message:'Please try again.');}finally{setSavingEquity(false);}};
  const chip=(label:string,on:boolean,press:()=>void,key:string)=><PressableScale key={key} accessibilityRole="button" accessibilityState={{selected:on}} onPress={press} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:on?C.primary:C.border,backgroundColor:on?C.selBg:'transparent'}}><Text style={{color:on?C.accent:C.muted,fontWeight:'700',fontSize:11}}>{label}</Text></PressableScale>;
  const row=(label:string,value:string,color:string=C.text)=><View key={label} style={{flexDirection:'row',justifyContent:'space-between',marginTop:4}}><Text style={s.muted}>{label}</Text><Text style={{color,fontWeight:'800',fontSize:12}}>{value}</Text></View>;

  return <View style={{marginTop:14}}>
    <SectionTitle>MANUAL DEMO ORDER</SectionTitle>
    <View style={s.panel}>
      <Text style={{color:C.text,fontWeight:'700',fontSize:14}}>{chartSymbol.replace('USDT','')} / USDT · {chartVenue}</Text>
      <Text style={s.muted}>{entry>0?'Market reference '+formatPrice(entry):'No fresh price for this pair yet. Open it on the Markets tab so the feed starts.'} · change the pair on the Markets chart.</Text>
      <View style={{flexDirection:'row',gap:8,marginTop:10}}>
        {chip('BUY / LONG',side==='BUY',()=>setSide('BUY'),'b')}{chip('SELL / SHORT',side==='SELL',()=>setSide('SELL'),'s')}
      </View>
      <Text style={[s.muted,{marginTop:12}]}>STOP-LOSS</Text>
      <TextInput value={stopText} onChangeText={setStopText} keyboardType="decimal-pad" placeholder="Stop price" placeholderTextColor={C.muted} accessibilityLabel="Stop-loss price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{STOP_PCTS.map(p=>chip(p+'% away',false,()=>setStopPct(p),'sp'+p))}</View>
      <Text style={[s.muted,{marginTop:12}]}>TAKE-PROFIT (optional)</Text>
      <TextInput value={tpText} onChangeText={setTpText} keyboardType="decimal-pad" placeholder="Take-profit price" placeholderTextColor={C.muted} accessibilityLabel="Take-profit price" style={s.input}/>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{R_MULTIPLES.map(r=>chip(r+'R',false,()=>setTpR(r),'r'+r))}</View>
      <Text style={[s.muted,{marginTop:12}]}>RISK PER TRADE (limit {maxRisk}%)</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{RISKS.filter(r=>r<=maxRisk+1e-9).map(r=>chip(r+'%',riskPct===r,()=>setRiskPct(r),'k'+r))}</View>
      <View style={{marginTop:12,borderTopWidth:1,borderColor:C.border,paddingTop:8}}>
        {row('Size',check.quantity>0?qtyString(check.quantity):'—')}
        {row('Risk if stopped',check.quantity>0?'$'+check.riskAmount.toFixed(2):'—',C.red)}
        {row('Notional',check.quantity>0?'$'+check.notional.toFixed(2):'—')}
        {row('Reward / risk',check.rewardRisk?check.rewardRisk.toFixed(2)+' : 1':'—',check.rewardRisk&&check.rewardRisk>=1.5?C.green:C.amber)}
        {row('Stop distance',check.stopDistancePct>0?check.stopDistancePct.toFixed(2)+'%':'—')}
        {row('Leverage used',check.quantity>0?check.leverage.toFixed(2)+'x':'—',check.leverage>5?C.amber:C.text)}
      </View>
      {stopText!==''&&!check.ok?<Text style={s.error}>{check.problems[0]}</Text>:null}
      {blocked?<Text style={s.error}>{global?.emergency_stop?'Emergency stop is active. New orders are blocked.':'Trading is deactivated.'}</Text>:null}
      <View style={{marginTop:10}}><Button title={busy?'WORKING…':'PLACE DEMO ORDER'} onPress={submit} disabled={busy||blocked||!check.ok||entry<=0}/></View>
    </View>
  </View>;
}
