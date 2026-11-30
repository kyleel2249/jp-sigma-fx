import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Text,TextInput,View} from 'react-native';
import {C} from './theme';
import {s} from './styles';
import {Button,NoticeTitle,SectionTitle} from './components';
import {PressableScale} from './ui';
import {ApiError} from './apiClient';
import type {Api} from './types';
import {mt5StateLabel,newMt5ClientOrderId,parseMt5Draft,type Mt5Draft} from './mt5Form';

type Account={server:string|null;broker:string|null;currency:string|null;balance:number;equity:number;tradeAllowed:boolean;investorMode:boolean;loginMasked:string|null};
type Status={configured:boolean;connected:boolean;connectionError:string|null;account:Account|null;executionEnabled:boolean;limits:{maxLots:number;maxSpreadBps:number};unresolvedOrders:number;note:string};
type Quote={bid:number;ask:number;spreadBps:number;stale:boolean};
type Pos={id:string;symbol:string;side:string;volume:number;openPrice:number|null;currentPrice:number|null;stopLoss:number|null;takeProfit:number|null;profit:number|null};
type OrderRow={id:string;symbol:string;side:string;volume:number;state:string;error_code:string|null};

const fmt=(n:number|null|undefined,d=5)=>n==null?'-':String(Number(n.toFixed(d)));
const errText=(e:unknown)=>e instanceof Error?e.message:'Request failed.';

/** Owner-only MetaTrader 5 panel: connection, quote, order ticket, open positions and uncertain-order resolution. Hidden for non-owners. */
export function Mt5Panel({api}:{api:Api}){
  const[status,setStatus]=useState<Status|null>(null),[hidden,setHidden]=useState(false);
  const[quote,setQuote]=useState<Quote|null>(null),[positions,setPositions]=useState<Pos[]>([]),[orders,setOrders]=useState<OrderRow[]>([]);
  const[draft,setDraft]=useState<Mt5Draft>({symbol:'EURUSD',side:'BUY',volume:'0.01',stopLoss:'',takeProfit:''});
  const[confirming,setConfirming]=useState(false),[closing,setClosing]=useState<string|null>(null);
  const[busy,setBusy]=useState(false),[msg,setMsg]=useState('');
  const clientId=useRef(newMt5ClientOrderId());

  const load=useCallback(async()=>{
    try{
      const st:Status=await api('/v1/mt5/status');
      setStatus(st);setHidden(false);
      if(st.connected){
        const[p,o]=await Promise.all([api('/v1/mt5/positions'),api('/v1/mt5/orders')]);
        setPositions(p.positions??[]);setOrders(o.orders??[]);
      }
    }catch(e){
      // Non-owners get 403: show nothing. Other failures keep the panel visible with the reason.
      if(e instanceof ApiError&&e.status===403)setHidden(true);else setMsg(errText(e));
    }
  },[api]);
  useEffect(()=>{void load()},[load]);
  if(hidden)return null;

  const set=(patch:Partial<Mt5Draft>)=>{setDraft(d=>({...d,...patch}));setConfirming(false);setMsg('')};
  const reference=quote?(draft.side==='BUY'?quote.ask:quote.bid):null;

  async function refreshQuote(){
    setBusy(true);setMsg('');
    try{setQuote(await api('/v1/mt5/quote?symbol='+encodeURIComponent(draft.symbol.trim())))}
    catch(e){setQuote(null);setMsg(errText(e))}finally{setBusy(false)}
  }
  function review(){
    const parsed=parseMt5Draft(draft,reference);
    if(!parsed.ok){setMsg(parsed.reason);return}
    setConfirming(true);setMsg('');
  }
  async function submit(){
    const parsed=parseMt5Draft(draft,reference);
    if(!parsed.ok){setMsg(parsed.reason);setConfirming(false);return}
    setBusy(true);setMsg('');
    try{
      const res=await api('/v1/mt5/orders','POST',{clientOrderId:clientId.current,...parsed.payload});
      if(res.error)setMsg((res.reason??res.error)+' Do not resend: the same ticket is protected against duplicates.');
      else{setMsg('Order sent: '+mt5StateLabel(res.order?.state??'FILLED')+'.');clientId.current=newMt5ClientOrderId()}
      setConfirming(false);await load();
    }catch(e){
      setMsg(errText(e));setConfirming(false);
      // A definitive server answer means this ticket is finished; a timeout keeps the id so a retry cannot double-send.
      if(e instanceof ApiError&&e.status!==null)clientId.current=newMt5ClientOrderId();
      await load();
    }finally{setBusy(false)}
  }
  async function closePos(id:string){
    setBusy(true);setMsg('');
    try{
      const res=await api('/v1/mt5/positions/'+id+'/close','POST');
      setMsg(res.closed===true?'Position closed.':(res.reason??'Close result uncertain. Check MT5.'));
    }catch(e){setMsg(errText(e))}finally{setClosing(null);setBusy(false);await load()}
  }
  async function resolve(id:string,resolution:'EXECUTED'|'NOT_EXECUTED'){
    setBusy(true);setMsg('');
    try{await api('/v1/mt5/orders/'+id+'/resolve','POST',{resolution,confirm:true});setMsg('Order marked '+resolution.replace('_',' ').toLowerCase()+'.')}
    catch(e){setMsg(errText(e))}finally{setBusy(false);await load()}
  }

  const acct=status?.account??null;
  const uncertain=orders.filter(o=>o.state==='UNKNOWN');
  const canTrade=Boolean(status?.executionEnabled)&&!busy;

  return <View style={{marginTop:14}}>
    <SectionTitle>METATRADER 5</SectionTitle>
    {!status?<Text style={s.muted}>Loading MT5 status...</Text>:!status.configured?
      <View style={s.notice}><NoticeTitle color={C.amber}>MT5 NOT CONNECTED</NoticeTitle><Text style={s.muted}>Set the Worker secrets MT5_API_TOKEN and MT5_ACCOUNT_ID (see docs/MT5.md), then reopen this screen.</Text></View>:
      !status.connected?<View style={s.notice}><NoticeTitle color={C.red}>CANNOT REACH MT5</NoticeTitle><Text style={s.muted}>{status.connectionError??'Connection failed.'}</Text><Button title="RETRY" onPress={()=>void load()}/></View>:<>
      <View style={s.panel}>
        <View style={s.row}><Text style={s.label}>Server</Text><Text style={s.status}>{acct?.server??'-'}</Text></View>
        <View style={s.row}><Text style={s.label}>Account</Text><Text style={s.status}>{acct?.loginMasked??'-'}</Text></View>
        <View style={s.row}><Text style={s.label}>Equity</Text><Text style={s.status}>{fmt(acct?.equity,2)} {acct?.currency??''}</Text></View>
        <View style={s.row}><Text style={s.label}>Trading</Text><Text style={[s.status,{color:status.executionEnabled?C.green:C.amber}]}>{status.executionEnabled?'ENABLED':acct?.investorMode?'READ-ONLY (INVESTOR)':'NOT ALLOWED'}</Text></View>
        <Text style={s.muted}>Orders run on this MT5 account (a demo server trades demo money). Max {status.limits.maxLots} lots per order. Every order is checked by the server risk gates and needs a stop-loss.</Text>
      </View>

      {uncertain.length>0?<View style={s.notice}><NoticeTitle color={C.red}>ORDER RESULT UNCERTAIN</NoticeTitle>
        <Text style={s.muted}>New orders are blocked until you check the MT5 terminal and settle this.</Text>
        {uncertain.map(o=><View key={o.id} style={{marginTop:6}}><Text style={{color:C.text,fontWeight:'800',fontSize:12}}>{o.side} {o.volume} {o.symbol}</Text>
          <View style={{flexDirection:'row',gap:8,marginTop:4}}><View style={{flex:1}}><Button title="IT WAS PLACED" onPress={()=>void resolve(o.id,'EXECUTED')} disabled={busy}/></View><View style={{flex:1}}><Button title="NOT PLACED" onPress={()=>void resolve(o.id,'NOT_EXECUTED')} disabled={busy}/></View></View></View>)}
      </View>:null}

      <View style={s.panel}>
        <Text style={{color:C.accent,fontSize:13,fontWeight:'600'}}>ORDER TICKET</Text>
        <TextInput value={draft.symbol} onChangeText={t=>{set({symbol:t.toUpperCase()});setQuote(null)}} autoCapitalize="characters" autoCorrect={false} accessibilityLabel="MT5 symbol" placeholder="EURUSD" placeholderTextColor={C.muted} style={s.input}/>
        <View style={{flexDirection:'row',gap:8,marginVertical:6}}>
          {(['BUY','SELL'] as const).map(side=><PressableScale key={side} accessibilityRole="button" accessibilityState={{selected:draft.side===side}} onPress={()=>set({side})} style={{flex:1,alignItems:'center',paddingVertical:9,borderRadius:8,borderWidth:1,borderColor:draft.side===side?(side==='BUY'?C.green:C.red):'#334'}}><Text style={{color:draft.side===side?(side==='BUY'?C.green:C.red):C.text,fontWeight:'800'}}>{side}</Text></PressableScale>)}
        </View>
        <Button title={busy?'LOADING':'GET QUOTE'} onPress={()=>void refreshQuote()} disabled={busy}/>
        {quote?<Text style={[s.muted,{color:quote.stale?C.amber:C.text,marginVertical:4}]}>Bid {fmt(quote.bid)}  Ask {fmt(quote.ask)}  Spread {fmt(quote.spreadBps,1)} bps{quote.stale?'  (STALE: market may be closed)':''}</Text>:null}
        <TextInput value={draft.volume} onChangeText={t=>set({volume:t})} keyboardType="decimal-pad" accessibilityLabel="Volume in lots" placeholder="Volume (lots)" placeholderTextColor={C.muted} style={s.input}/>
        <TextInput value={draft.stopLoss} onChangeText={t=>set({stopLoss:t})} keyboardType="decimal-pad" accessibilityLabel="Stop-loss price" placeholder="Stop-loss price (required)" placeholderTextColor={C.muted} style={s.input}/>
        <TextInput value={draft.takeProfit} onChangeText={t=>set({takeProfit:t})} keyboardType="decimal-pad" accessibilityLabel="Take-profit price" placeholder="Take-profit price (optional)" placeholderTextColor={C.muted} style={s.input}/>
        {!confirming?<Button title="REVIEW ORDER" onPress={review} disabled={!canTrade}/>:<View style={s.notice}>
          <NoticeTitle color={C.amber}>CONFIRM</NoticeTitle>
          <Text style={{color:C.text,fontSize:13}}>{draft.side} {draft.volume} lots {draft.symbol} on {acct?.server??'MT5'}, stop {draft.stopLoss}{draft.takeProfit.trim()?', target '+draft.takeProfit:''}</Text>
          <View style={{flexDirection:'row',gap:8,marginTop:6}}><View style={{flex:1}}><Button title={busy?'SENDING':'SEND ORDER'} onPress={()=>void submit()} disabled={busy}/></View><View style={{flex:1}}><Button title="CANCEL" onPress={()=>setConfirming(false)} disabled={busy}/></View></View>
        </View>}
      </View>

      <Text style={{color:C.accent,fontSize:13,fontWeight:'600',marginTop:10}}>OPEN POSITIONS</Text>
      {positions.length===0?<Text style={s.muted}>No open MT5 positions.</Text>:positions.map(p=><View key={p.id} style={{borderTopWidth:1,borderColor:C.border,paddingVertical:8}}>
        <View style={{flexDirection:'row',justifyContent:'space-between'}}><Text style={{color:C.text,fontWeight:'800',fontSize:13}}>{p.side} {p.volume} {p.symbol}</Text><Text style={{color:(p.profit??0)>=0?C.green:C.red,fontWeight:'800',fontSize:13}}>{fmt(p.profit,2)}</Text></View>
        <Text style={s.muted}>Entry {fmt(p.openPrice)}  Now {fmt(p.currentPrice)}  SL {fmt(p.stopLoss)}  TP {fmt(p.takeProfit)}</Text>
        {closing===p.id?<View style={{flexDirection:'row',gap:8,marginTop:4}}><View style={{flex:1}}><Button title="CONFIRM CLOSE" onPress={()=>void closePos(p.id)} disabled={busy}/></View><View style={{flex:1}}><Button title="KEEP" onPress={()=>setClosing(null)} disabled={busy}/></View></View>:<Button title="CLOSE POSITION" onPress={()=>setClosing(p.id)} disabled={busy}/>}
      </View>)}

      {orders.length>0?<><Text style={{color:C.accent,fontSize:13,fontWeight:'600',marginTop:10}}>RECENT ORDERS</Text>
        {orders.slice(0,5).map(o=><View key={o.id} style={s.row}><Text style={s.label}>{o.side} {o.volume} {o.symbol}</Text><Text style={[s.status,o.state==='UNKNOWN'&&{color:C.red},o.state==='REJECTED'&&{color:C.amber}]}>{mt5StateLabel(o.state)}</Text></View>)}</>:null}
    </>}
    {msg?<Text style={[s.muted,{color:C.text,marginVertical:6}]} accessibilityLiveRegion="polite">{msg}</Text>:null}
  </View>;
}
