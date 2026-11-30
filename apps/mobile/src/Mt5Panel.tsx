import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,AppState,Switch,Text,TextInput,View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {C} from './theme';
import {s} from './styles';
import {PressableScale} from './ui';
import {Button,SectionTitle} from './components';
import {LiveChart} from './LiveChart';
import {formatPrice,type IntervalId} from './chartMath';
import {checkMt5Move,isUnresolved,mt5Levels,newClientOrderId,suggestStops,type Mt5Autotrade,type Mt5Order,type Mt5Position,type Mt5Preview,type Mt5Status,type Mt5SymbolInfo} from './mt5';
import type {Api} from './types';

const PREF='prefs:mt5-symbol';
const message=(e:unknown)=>e instanceof Error?e.message:'Request failed';

function Chip({label,selected,onPress}:{label:string;selected:boolean;onPress:()=>void}){
  return <PressableScale accessibilityRole="button" accessibilityState={{selected}} onPress={onPress} style={[s.pairChip,selected&&s.pairChipActive]}><Text style={[s.pairChipText,selected&&{color:C.accent}]}>{label}</Text></PressableScale>;
}

/** MetaTrader 5: live broker chart, risk-checked demo orders, positions and the MT5 auto-trader. */
export function Mt5Panel({api,interval,onIntervalChange}:{api:Api;interval:IntervalId;onIntervalChange:(i:IntervalId)=>void}){
  const apiRef=useRef(api);apiRef.current=api;
  const chartApi=useCallback<Api>((path,method,body)=>apiRef.current(path,method,body),[]);
  const[status,setStatus]=useState<Mt5Status|null>(null);
  const[symbol,setSymbol]=useState(''),[search,setSearch]=useState(''),[found,setFound]=useState<Mt5SymbolInfo[]>([]);
  const[positions,setPositions]=useState<Mt5Position[]>([]),[orders,setOrders]=useState<Mt5Order[]>([]),[auto,setAuto]=useState<Mt5Autotrade|null>(null);
  const[side,setSide]=useState<'BUY'|'SELL'>('BUY'),[stop,setStop]=useState(''),[target,setTarget]=useState(''),[lots,setLots]=useState('');
  const[preview,setPreview]=useState<Mt5Preview|null>(null),[ticket,setTicket]=useState<string|null>(null);
  const[busy,setBusy]=useState(false),[note,setNote]=useState('');
  const orderId=useRef(newClientOrderId());

  const refresh=useCallback(async()=>{
    try{
      const st=await apiRef.current('/v1/mt5/status') as Mt5Status;setStatus(st);
      if(!st.ownerAllowed)return;
      const[o,a]=await Promise.all([apiRef.current('/v1/mt5/orders'),apiRef.current('/v1/mt5/autotrade')]);
      setOrders(o.orders??[]);setAuto(a);
      if(st.connected)setPositions((await apiRef.current('/v1/mt5/positions')).positions??[]);else setPositions([]);
    }catch(e){setNote(message(e))}
  },[]);
  // Non-owners are checked once; the owner's view refreshes while the app is in the foreground.
  const ownerAllowed=status?.ownerAllowed;
  useEffect(()=>{
    void refresh();
    if(ownerAllowed===false)return;
    const t=setInterval(()=>{if(AppState.currentState!=='background')void refresh()},15_000);return()=>clearInterval(t);
  },[refresh,ownerAllowed]);
  useEffect(()=>{AsyncStorage.getItem(PREF).then(v=>{if(v)setSymbol(current=>current||v)}).catch(()=>undefined)},[]);
  // Any change to the ticket starts a new idempotency key and invalidates the preview.
  useEffect(()=>{orderId.current=newClientOrderId();setPreview(null)},[symbol,side,stop,target,lots]);

  if(!status||!status.ownerAllowed)return null;

  const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setNote('');try{await fn()}catch(e){setNote(message(e))}finally{setBusy(false);void refresh()}};
  const choose=(name:string)=>{setSymbol(name);setStop('');setTarget('');setTicket(null);setFound([]);setSearch('');AsyncStorage.setItem(PREF,name).catch(()=>undefined)};
  const find=()=>run(async()=>{const r=await apiRef.current('/v1/mt5/symbols?search='+encodeURIComponent(search));setFound(r.symbols??[]);if(!r.symbols?.length)setNote('No broker symbol matches.')});
  const suggest=()=>run(async()=>{
    const r=await apiRef.current('/v1/mt5/candles?symbol='+encodeURIComponent(symbol)+'&interval=1m&limit=2');
    const price=side==='BUY'?r.ask:r.bid;if(!price)throw new Error('No broker quote available.');
    const v=suggestStops(side,price,r.digits);setStop(v.stop);setTarget(v.target);
  });
  const body=()=>({symbol,side,stopPrice:stop.trim(),takeProfitPrice:target.trim(),...(lots.trim()?{volume:lots.trim()}:{})});
  const check=()=>run(async()=>{
    const key=orderId.current,result=await apiRef.current('/v1/mt5/orders/preview','POST',body());
    if(key===orderId.current)setPreview(result); // ignore a result for a ticket that has since been edited
  });
  const send=()=>{
    if(!preview?.plan.approved)return;
    const plan=preview.plan,request={...body(),volume:String(plan.volume),clientOrderId:orderId.current};
    Alert.alert('Send to MetaTrader 5?',side+' '+plan.volume+' lot '+symbol+'\nStop '+stop+' · Target '+target+'\nLoss at stop ≈ '+plan.riskAmount.toFixed(2)+' '+preview.currency+'\nBroker demo account.',[{text:'Cancel',style:'cancel'},{text:'Send',onPress:()=>void run(async()=>{
      const r=await apiRef.current('/v1/mt5/orders','POST',request);
      const o=r.order as Mt5Order;
      setNote(o.state==='FILLED'?(o.result?.warning??'Order filled at the broker.'):o.state==='UNKNOWN'?'Result uncertain. Check MetaTrader 5, then reconcile below.':'Order '+o.state.toLowerCase()+(o.result?.reason?': '+o.result.reason:''));
      orderId.current=newClientOrderId();setPreview(null);
    })}]);
  };
  const move=(p:Mt5Position,key:'stop'|'tp',price:number)=>{
    const label=key==='stop'?'stop-loss':'take-profit',problem=checkMt5Move(p,key,price);
    if(problem){Alert.alert('Cannot move '+label,problem);return}
    const value=price.toFixed(p.digits);
    Alert.alert('Move '+label+'?','Set the '+label+' for '+p.symbol+' to '+value+' in MetaTrader 5?',[{text:'Cancel',style:'cancel'},{text:'Confirm',onPress:()=>void run(async()=>{await apiRef.current('/v1/mt5/positions/'+p.ticket+'/levels','PATCH',key==='stop'?{stopPrice:value}:{takeProfitPrice:value})})}]);
  };
  const close=(p:Mt5Position)=>Alert.alert('Close position?',p.side+' '+p.volume+' '+p.symbol+' at market',[{text:'Cancel',style:'cancel'},{text:'Close',style:'destructive',onPress:()=>void run(async()=>{await apiRef.current('/v1/mt5/positions/'+p.ticket+'/close','POST',{})})}]);
  const reconcile=(o:Mt5Order,confirmation?:string)=>run(async()=>{const r=await apiRef.current('/v1/mt5/orders/'+o.clientOrderId+'/reconcile','POST',confirmation?{confirmation}:{});setNote('Order is '+r.order.state)});
  const saveAuto=(enabled:boolean,symbols:string[],timeframe:string)=>run(async()=>setAuto(await apiRef.current('/v1/mt5/autotrade','PUT',{enabled,symbols,interval:timeframe})));

  const account=status.account,shown=positions.find(p=>p.ticket===ticket&&p.symbol===symbol)??positions.find(p=>p.symbol===symbol);
  const canTrade=Boolean(status.connected&&status.ordersAllowed);
  return <>
    <SectionTitle>METATRADER 5</SectionTitle>
    <View style={s.panel}>
      <View style={s.row}><Text style={s.label}>Broker connection</Text><Text style={[s.status,!status.connected&&{color:C.red}]}>{status.connected?(account?.demo?'CONNECTED · DEMO':'CONNECTED · REAL (READ ONLY)'):status.configured?'OFFLINE':'NOT CONFIGURED'}</Text></View>
      {account?<><Text style={s.muted}>{account.company} · {account.server} · login {account.login}</Text>
        <Text style={s.muted}>Balance {account.balance.toFixed(2)} · Equity {account.equity.toFixed(2)} · Floating {account.profit.toFixed(2)} {account.currency}</Text></>:null}
      {status.reason?<Text style={s.muted}>{status.reason}</Text>:null}
      {status.connected&&account&&!account.demo?<Text style={[s.muted,{color:C.amber}]}>Real-money orders are locked. Log the terminal in to a demo account to trade from the app.</Text>:null}
      {status.connected&&account?.demo&&!status.ordersAllowed?<Text style={[s.muted,{color:C.amber}]}>Enable Algo Trading in MetaTrader 5 to place orders.</Text>:null}
      {note?<Text style={[s.muted,{color:C.text}]} accessibilityLiveRegion="polite">{note}</Text>:null}
      {status.connected?<>
        <TextInput value={search} onChangeText={setSearch} onSubmitEditing={()=>void find()} placeholder="Search broker symbols (EURUSD, XAUUSD, US30)" placeholderTextColor={C.muted} autoCapitalize="characters" autoCorrect={false} accessibilityLabel="Search MetaTrader 5 symbols" style={s.input}/>
        <Button title="SEARCH SYMBOLS" onPress={()=>void find()} disabled={busy}/>
        <View style={s.chipRow}>{found.map(f=><Chip key={f.symbol} label={f.symbol} selected={f.symbol===symbol} onPress={()=>choose(f.symbol)}/>)}</View>
      </>:null}
    </View>
    {symbol&&status.configured?<View style={s.chartWrap}><LiveChart api={chartApi} venue="MT5" symbol={symbol} interval={interval} onIntervalChange={onIntervalChange} levels={mt5Levels(shown)} onLevelChange={shown&&canTrade?(k,price)=>move(shown,k,price):undefined}/></View>:null}
    {symbol&&canTrade?<View style={s.panel}>
      <Text style={s.label}>NEW MT5 ORDER · {symbol}</Text>
      <View style={s.chipRow}>{(['BUY','SELL'] as const).map(v=><Chip key={v} label={v} selected={side===v} onPress={()=>{setSide(v);setStop('');setTarget('')}}/>)}</View>
      <TextInput value={stop} onChangeText={setStop} placeholder="Stop-loss price (required)" placeholderTextColor={C.muted} keyboardType="decimal-pad" accessibilityLabel="Stop-loss price" style={s.input}/>
      <TextInput value={target} onChangeText={setTarget} placeholder="Take-profit price (required)" placeholderTextColor={C.muted} keyboardType="decimal-pad" accessibilityLabel="Take-profit price" style={s.input}/>
      <TextInput value={lots} onChangeText={setLots} placeholder="Lots (blank = size from risk limit)" placeholderTextColor={C.muted} keyboardType="decimal-pad" accessibilityLabel="Lot size" style={s.input}/>
      <Button title="SUGGEST STOPS" neutral onPress={()=>void suggest()} disabled={busy}/>
      <Button title="CHECK RISK" onPress={()=>void check()} disabled={busy||!stop||!target}/>
      {preview?preview.plan.approved?<Text style={s.muted}>Approved: {preview.plan.volume} lot at ≈ {formatPrice(preview.quote.price,preview.quote.digits)} · loss at stop {preview.plan.riskAmount.toFixed(2)} {preview.currency} · margin {preview.plan.marginRequired.toFixed(2)}</Text>:<Text style={[s.muted,{color:C.red}]}>Blocked: {preview.plan.reason}</Text>:null}
      <Button title="SEND ORDER" onPress={send} disabled={busy||!preview?.plan.approved}/>
    </View>:null}
    {status.connected?<View style={s.panel}>
      <Text style={s.label}>OPEN MT5 POSITIONS</Text>
      {positions.length===0?<Text style={s.muted}>No open positions.</Text>:positions.map(p=><View key={p.ticket} style={s.position}>
        <PressableScale accessibilityRole="button" accessibilityLabel={'Show '+p.symbol+' on chart'} onPress={()=>{choose(p.symbol);setTicket(p.ticket)}} style={{flex:1}}><Text style={s.label}>{p.symbol} · {p.side} · {p.volume} lot{p.fromBot?' · BOT':''}</Text><Text style={s.muted}>Entry {formatPrice(p.openPrice,p.digits)} · SL {p.stopLoss?formatPrice(p.stopLoss,p.digits):'none'} · TP {p.takeProfit?formatPrice(p.takeProfit,p.digits):'none'} · P/L {p.profit.toFixed(2)}</Text></PressableScale>
        <Button title="CLOSE" danger onPress={()=>close(p)} disabled={busy||!canTrade}/>
      </View>)}
    </View>:null}
    {orders.length?<View style={s.panel}><Text style={s.label}>RECENT MT5 ORDERS</Text>{orders.slice(0,8).map(o=><View key={o.clientOrderId}>
      <Text style={[s.muted,isUnresolved(o.state)&&{color:C.amber}]}>{o.state} · {o.side} {o.volume} {o.symbol} · {o.source}{o.result?.reason?' · '+o.result.reason:''}</Text>
      {isUnresolved(o.state)?<><Button title="RECONCILE" onPress={()=>void reconcile(o)} disabled={busy}/><Button title="IT NEVER EXECUTED" danger disabled={busy} onPress={()=>Alert.alert('Confirm after checking MetaTrader 5','Only continue if the terminal shows no position or deal for this order.',[{text:'Cancel',style:'cancel'},{text:'Confirm',style:'destructive',onPress:()=>void reconcile(o,'CONFIRMED NOT EXECUTED')}])}/></>:null}
    </View>)}</View>:null}
    {auto?<View style={s.panel}>
      <View style={s.control}><View style={s.copy}><Text style={s.label}>MT5 auto-trade (demo)</Text><Text style={s.muted}>Every minute, enabled agents scan closed {auto.enabled?auto.interval:interval} candles. Global switch and emergency stop apply.</Text></View>
        <Switch value={auto.enabled} disabled={busy||(!auto.enabled&&auto.symbols.length===0)} onValueChange={v=>void saveAuto(v,auto.symbols,v?interval:auto.interval)} trackColor={{true:C.primary}}/></View>
      <View style={s.chipRow}>{auto.symbols.map(x=><Chip key={x} label={x+'  ✕'} selected onPress={()=>{const rest=auto.symbols.filter(y=>y!==x);void saveAuto(auto.enabled&&rest.length>0,rest,auto.interval)}}/>)}</View>
      <Button title={'ADD '+(symbol||'SYMBOL')+' · '+interval.toUpperCase()} onPress={()=>void saveAuto(auto.enabled,[...auto.symbols,symbol],interval)} disabled={busy||!symbol||auto.symbols.includes(symbol)||auto.symbols.length>=auto.maxSymbols}/>
      <Button title="RUN MT5 AGENT CYCLE NOW" disabled={busy||!canTrade||auto.symbols.length===0} onPress={()=>void run(async()=>{
        const r=await apiRef.current('/v1/mt5/agents/cycle','POST',{});
        setNote('Cycle '+r.status+(r.reason?': '+r.reason:'')+(r.orders??[]).map((o:{symbol:string;status:string;reason?:string})=>'\n'+o.symbol+' · '+o.status+(o.reason?' · '+o.reason:'')).join('')+(r.status==='evaluated'&&!r.signals?.length?'\nNo signals on the latest closed candles.':''));
      })}/>
    </View>:null}
  </>;
}
