import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Animated,Easing,StyleSheet,Text,View,type GestureResponderEvent,type LayoutChangeEvent} from 'react-native';
import Svg,{Circle,Line,Path,Rect,Text as SvgText} from 'react-native-svg';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {C} from './theme';
import {PressableScale} from './ui';
import {DEFAULT_VISIBLE,INTERVALS,changePercent,clampWindow,formatClock,formatPrice,formatVolume,gridPrices,nearestLevel,priceScale,priceToY,sma,yToPrice,type IntervalId,type Venue} from './chartMath';
import {bollinger,emaCloses,macd,rsi,seriesRange,vwap,type Series} from './indicators';
import {bandPath,rectsPath,seriesPath} from './spark';
import {ageLabel} from './cache';
import type {ChartLevel} from './levels';
import {useLiveCandles,type FeedState} from './useLiveCandles';

type Api=(path:string,method?:string,body?:unknown)=>Promise<any>;
type Props={api:Api;venue:Venue;symbol:string;interval:IntervalId;feedSource?:'exchange'|'mt5';mt5Provider?:'METAAPI'|'SELF_HOSTED';mt5Symbol?:string;onIntervalChange?:(i:IntervalId)=>void;compact?:boolean;onOpen?:()=>void;
  levels?:ChartLevel[];onLevelChange?:((key:'stop'|'tp',price:number)=>void)|undefined};
type IndicatorId='ma'|'ema'|'bb'|'vwap'|'rsi'|'macd';

const INDICATORS:Array<{id:IndicatorId;label:string;color:string}>=[
  {id:'ma',label:'MA20',color:C.amber},{id:'ema',label:'EMA20',color:'#4DA3FF'},{id:'bb',label:'BB',color:'#B28DFF'},
  {id:'vwap',label:'VWAP',color:'#FF8AD8'},{id:'rsi',label:'RSI',color:'#B28DFF'},{id:'macd',label:'MACD',color:'#4DA3FF'},
];
const PREF_KEY='prefs:chart-indicators';
const DEFAULT_ON:IndicatorId[]=['ma'];
const STATE_META:Record<FeedState,{label:string;color:string}>={
  live:{label:'LIVE · STREAMING',color:C.green},
  polling:{label:'DELAYED · REFRESH EVERY 15s',color:C.amber},
  connecting:{label:'CONNECTING…',color:C.muted},
  error:{label:'FEED UNAVAILABLE',color:C.red},
};
const LEVEL_META:Record<ChartLevel['key'],{tag:string;color:string}>={entry:{tag:'ENTRY',color:C.muted},stop:{tag:'SL',color:C.red},tp:{tag:'TP',color:C.green},bidWall:{tag:'BID WALL',color:C.green},askWall:{tag:'ASK WALL',color:C.red}};
const SUB_H=56,GAP=6,AXIS=62;

export function LiveChart({api,venue,symbol,interval,feedSource='exchange',mt5Provider='METAAPI',mt5Symbol,onIntervalChange,compact=false,onOpen,levels=[],onLevelChange}:Props){
  const{candles,state,error,updatedAt,refresh,cachedAt}=useLiveCandles(api,venue,symbol,interval,true,feedSource,mt5Provider,mt5Symbol??symbol);
  const[width,setWidth]=useState(0);
  const[cursor,setCursor]=useState<number|null>(null);
  const[flashUp,setFlashUp]=useState(true);
  const[active,setActive]=useState<IndicatorId[]>(DEFAULT_ON);
  const[visibleN,setVisibleN]=useState(DEFAULT_VISIBLE),[panBack,setPanBack]=useState(0);
  const[drag,setDrag]=useState<{key:'stop'|'tp';price:number}|null>(null);
  const pulse=useRef(new Animated.Value(0.35)).current;
  const flash=useRef(new Animated.Value(0)).current;
  const prevClose=useRef<number|null>(null);

  useEffect(()=>{AsyncStorage.getItem(PREF_KEY).then(v=>{if(v){const p=JSON.parse(v) as IndicatorId[];if(Array.isArray(p))setActive(p.filter(x=>INDICATORS.some(i=>i.id===x)))}}).catch(()=>undefined)},[]);
  const toggle=(id:IndicatorId)=>setActive(a=>{const next=a.includes(id)?a.filter(x=>x!==id):[...a,id];AsyncStorage.setItem(PREF_KEY,JSON.stringify(next)).catch(()=>undefined);return next});
  const on=(id:IndicatorId)=>!compact&&active.includes(id);

  const win=clampWindow(candles.length,visibleN,panBack);
  const end=candles.length-win.panBack,start=Math.max(0,end-win.visible);
  const view=useMemo(()=>candles.slice(start,end),[candles,start,end]);
  const n=view.length,last=candles.length?candles[candles.length-1]!:null;
  const ind=useMemo(()=>({ma:sma(candles,20) as Series,ema:emaCloses(candles,20),bb:bollinger(candles),vwap:vwap(candles),rsi:rsi(candles),macd:macd(candles)}),[candles]);

  const panes=(['rsi','macd'] as const).filter(p=>on(p));
  const PRICE_H=compact?110:230,VOL_H=compact?0:40,TIME_H=compact?0:18;
  const totalH=PRICE_H+VOL_H+panes.length*(SUB_H+GAP)+TIME_H;
  const axisW=compact?0:AXIS,plotW=Math.max(0,width-axisW);
  const slot=plotW/Math.max(1,win.visible),offset=(win.visible-n)*slot;
  const xAt=(i:number)=>offset+i*slot+slot/2;

  const levelsEff=levels.map(l=>drag&&drag.key===l.key?{...l,price:drag.price}:l);
  const scale=useMemo(()=>{
    let lo=Infinity,hi=-Infinity;
    for(const c of view){if(c.low<lo)lo=c.low;if(c.high>hi)hi=c.high}
    const extend=(series:Series[])=>{const r=seriesRange(series,start,end);if(r){lo=Math.min(lo,r.min);hi=Math.max(hi,r.max)}};
    if(!compact){
      const s:Series[]=[];if(active.includes('ma'))s.push(ind.ma);if(active.includes('ema'))s.push(ind.ema);
      if(active.includes('bb'))s.push(ind.bb.upper,ind.bb.lower);if(active.includes('vwap'))s.push(ind.vwap);
      extend(s);
      const span=hi-lo||1;
      for(const l of levelsEff)if(l.price>lo-span*0.4&&l.price<hi+span*0.4){lo=Math.min(lo,l.price);hi=Math.max(hi,l.price)}
    }
    if(!Number.isFinite(lo))return priceScale([]);
    return priceScale([{time:0,open:lo,high:hi,low:lo,close:hi,volume:0}]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[view,start,end,ind,active,compact,levels,drag]);
  const yP=(p:number)=>priceToY(p,scale,PRICE_H);
  const maxVol=useMemo(()=>view.reduce((m,c)=>Math.max(m,c.volume),0),[view]);
  const shown=cursor!==null&&view[cursor]?view[cursor]!:last;
  const change=changePercent(candles);
  const meta=feedSource==='mt5'?(state==='error'?{label:'MT5 BROKER FEED · ERROR',color:C.red}:state==='connecting'?{label:'CONNECTING TO MT5 BROKER…',color:C.muted}:{label:'LIVE · MT5 BROKER · 2s REFRESH',color:C.green}):cachedAt!==null?{label:'OFFLINE · SAVED CANDLES · '+ageLabel(Date.now()-cachedAt).toUpperCase(),color:C.amber}:STATE_META[state];

  useEffect(()=>{
    const loop=Animated.loop(Animated.sequence([
      Animated.timing(pulse,{toValue:1,duration:900,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),
      Animated.timing(pulse,{toValue:0.35,duration:900,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),
    ]));
    loop.start();return()=>loop.stop();
  },[pulse]);
  useEffect(()=>{prevClose.current=null;setCursor(null);setDrag(null);setVisibleN(DEFAULT_VISIBLE);setPanBack(0)},[venue,symbol,interval]);
  useEffect(()=>{
    const close=last?.close;
    if(close==null)return;
    const prev=prevClose.current;
    if(prev!=null&&close!==prev){setFlashUp(close>prev);flash.setValue(1);Animated.timing(flash,{toValue:0,duration:700,useNativeDriver:false}).start()}
    prevClose.current=close;
  },[last?.close,flash]);
  const flashColor=flash.interpolate({inputRange:[0,1],outputRange:[C.text,flashUp?C.green:C.red]});

  // ---- gestures: 1 finger = crosshair (or drag an SL/TP line), 2 fingers = pinch zoom + pan
  const mode=useRef<'none'|'cross'|'drag'|'pinch'>('none');
  const dragKey=useRef<'stop'|'tp'|null>(null),dragPrice=useRef(0);
  const pinch=useRef<{dist:number;mid:number;visible:number;pan:number}|null>(null);
  type T={pageX:number;pageY:number;locationX:number;locationY:number};
  const touches=(e:GestureResponderEvent)=>e.nativeEvent.touches as unknown as T[];
  const pickIndex=(x:number)=>{if(!n||slot<=0)return;setCursor(Math.max(0,Math.min(n-1,Math.floor((x-offset)/slot))))};
  const onGrant=(e:GestureResponderEvent)=>{
    const t=touches(e);
    if(t.length>=2){startPinch(t);return}
    const first=t[0];if(!first)return;
    const editable=onLevelChange?levelsEff.filter(l=>l.key==='stop'||l.key==='tp').map(l=>({key:l.key as 'stop'|'tp',y:yP(l.price)})):[];
    const hit=first.locationY<=PRICE_H?nearestLevel(first.locationY,editable,22):null;
    if(hit){mode.current='drag';dragKey.current=hit;dragPrice.current=levelsEff.find(l=>l.key===hit)!.price;setDrag({key:hit,price:dragPrice.current})}
    else{mode.current='cross';pickIndex(first.locationX)}
  };
  const startPinch=(t:T[])=>{
    mode.current='pinch';setCursor(null);setDrag(null);
    pinch.current={dist:Math.hypot(t[0]!.pageX-t[1]!.pageX,t[0]!.pageY-t[1]!.pageY)||1,mid:(t[0]!.pageX+t[1]!.pageX)/2,visible:win.visible,pan:win.panBack};
  };
  const onMove=(e:GestureResponderEvent)=>{
    const t=touches(e);
    if(t.length>=2){
      if(mode.current!=='pinch'||!pinch.current){startPinch(t);return}
      const p=pinch.current,dist=Math.hypot(t[0]!.pageX-t[1]!.pageX,t[0]!.pageY-t[1]!.pageY)||1,mid=(t[0]!.pageX+t[1]!.pageX)/2;
      const next=clampWindow(candles.length,p.visible*(p.dist/dist),p.pan+(slot>0?(mid-p.mid)/slot:0));
      setVisibleN(next.visible);setPanBack(next.panBack);return;
    }
    const first=t[0];if(!first)return;
    if(mode.current==='drag'&&dragKey.current){
      const price=Math.max(scale.min,Math.min(scale.max,yToPrice(Math.max(0,Math.min(PRICE_H,first.locationY)),scale,PRICE_H)));
      dragPrice.current=price;setDrag({key:dragKey.current,price});
    }else if(mode.current==='cross')pickIndex(first.locationX);
  };
  const onRelease=()=>{
    if(mode.current==='drag'&&dragKey.current){const key=dragKey.current,price=dragPrice.current;onLevelChange?.(key,price)}
    mode.current='none';dragKey.current=null;pinch.current=null;setDrag(null);setCursor(null);
  };
  const responder=compact?{}:{
    onStartShouldSetResponder:()=>true,onResponderGrant:onGrant,onResponderMove:onMove,onResponderRelease:onRelease,onResponderTerminate:onRelease,
    onResponderTerminationRequest:()=>mode.current==='none'||mode.current==='cross',
  };
  const zoomed=win.visible!==DEFAULT_VISIBLE||win.panBack>0;

  const lastColor=last&&last.close>=last.open?C.green:C.red;
  const yLast=last?yP(last.close):0;
  const upW:{x:number;y:number;w:number;h:number}[]=[],dnW:typeof upW=[],upB:typeof upW=[],dnB:typeof upW=[],upV:typeof upW=[],dnV:typeof upW=[];
  let wickUp='',wickDn='';
  view.forEach((c,i)=>{
    const up=c.close>=c.open,cx=xAt(i),yH=yP(c.high),yL=yP(c.low),yO=yP(c.open),yC=yP(c.close),bw=Math.max(1,slot*0.64);
    const wick='M'+cx.toFixed(1)+' '+yH.toFixed(1)+'V'+Math.max(yL,yH+1).toFixed(1);
    if(up)wickUp+=wick;else wickDn+=wick;
    (up?upB:dnB).push({x:cx-bw/2,y:Math.min(yO,yC),w:bw,h:Math.max(1.5,Math.abs(yO-yC))});
    if(!compact){const h=maxVol>0?Math.max(1,(c.volume/maxVol)*(VOL_H-4)):1;(up?upV:dnV).push({x:cx-bw/2,y:PRICE_H+2+(VOL_H-4-h)+2,w:bw,h})}
  });
  const slice=(s:Series)=>s.slice(start,end);
  const yTop=(i:number)=>PRICE_H+VOL_H+GAP+i*(SUB_H+GAP);

  const card=(
    <View style={st.card} accessibilityLabel={'Live candlestick chart '+symbol+' '+(last?formatPrice(last.close):'loading')}>
      <View style={st.head}>
        <View style={{flex:1,minWidth:0}}>
          <View style={st.titleRow}>
            <Animated.View style={[st.dot,{backgroundColor:meta.color,opacity:state==='live'&&cachedAt===null?pulse:1}]}/>
            <Text style={st.pair} numberOfLines={1}>{feedSource==='mt5'?(mt5Symbol??symbol):symbol.replace('USDT','')}<Text style={st.quote}>{feedSource==='mt5'?' · MT5 '+mt5Provider:' / USDT PERP · '+venue}</Text></Text>
          </View>
          <Text style={[st.state,{color:meta.color}]}>{meta.label}</Text>
        </View>
        <View style={{alignItems:'flex-end'}}>
          <Animated.Text style={[st.price,{color:flashColor}]}>{shown?formatPrice(shown.close):'—'}</Animated.Text>
          {change!==null?<Text style={[st.change,{color:change>=0?C.green:C.red}]}>{change>=0?'▲':'▼'} {Math.abs(change).toFixed(2)}%</Text>:null}
        </View>
      </View>
      {!compact&&shown?<Text style={st.ohlc}>O {formatPrice(shown.open)}  H {formatPrice(shown.high)}  L {formatPrice(shown.low)}  C {formatPrice(shown.close)}  ·  VOL {formatVolume(shown.volume)}  ·  {formatClock(shown.time,interval)}</Text>:null}
      <View onLayout={(e:LayoutChangeEvent)=>setWidth(e.nativeEvent.layout.width)} style={{height:totalH,marginTop:8}} {...responder}>
        {width>0&&n>0?<View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width={width} height={totalH}>
            {gridPrices(scale,compact?2:3).map(p=><React.Fragment key={'g'+p}>
              <Line x1={0} x2={plotW} y1={yP(p)} y2={yP(p)} stroke={C.border} strokeWidth={0.5}/>
              {!compact?<SvgText x={plotW+6} y={yP(p)+3} fill={C.muted} fontSize={8} fontWeight="700">{formatPrice(p)}</SvgText>:null}
            </React.Fragment>)}
            {on('bb')?<>
              <Path d={bandPath(slice(ind.bb.upper),slice(ind.bb.lower),xAt,yP)} fill="#B28DFF" fillOpacity={0.1}/>
              <Path d={seriesPath(slice(ind.bb.upper),xAt,yP)} stroke="#B28DFF" strokeWidth={1} fill="none"/>
              <Path d={seriesPath(slice(ind.bb.lower),xAt,yP)} stroke="#B28DFF" strokeWidth={1} fill="none"/>
              <Path d={seriesPath(slice(ind.bb.mid),xAt,yP)} stroke="#B28DFF" strokeWidth={0.8} strokeDasharray="3 3" fill="none"/>
            </>:null}
            <Path d={wickUp} stroke={C.green} strokeWidth={1} fill="none"/><Path d={wickDn} stroke={C.red} strokeWidth={1} fill="none"/>
            <Path d={rectsPath(upB)} fill={C.green}/><Path d={rectsPath(dnB)} fill={C.red}/>
            {on('ma')?<Path d={seriesPath(slice(ind.ma),xAt,yP)} stroke={C.amber} strokeWidth={1.5} fill="none"/>:null}
            {on('ema')?<Path d={seriesPath(slice(ind.ema),xAt,yP)} stroke="#4DA3FF" strokeWidth={1.5} fill="none"/>:null}
            {on('vwap')?<Path d={seriesPath(slice(ind.vwap),xAt,yP)} stroke="#FF8AD8" strokeWidth={1.4} strokeDasharray="6 3" fill="none"/>:null}
            {!compact?levelsEff.map(l=>{
              const m=LEVEL_META[l.key],y=Math.max(2,Math.min(PRICE_H-2,yP(l.price))),dragging=drag?.key===l.key,editable=!!onLevelChange&&(l.key==='stop'||l.key==='tp');
              return <React.Fragment key={l.key}>
                <Line x1={0} x2={plotW} y1={y} y2={y} stroke={m.color} strokeWidth={dragging?2:1.2} strokeDasharray={l.key==='entry'?'2 3':l.key==='bidWall'||l.key==='askWall'?'12 5':'7 4'} strokeOpacity={l.key==='bidWall'||l.key==='askWall'?0.75:1}/>
                <SvgText x={4} y={y-4} fill={m.color} fontSize={9} fontWeight="900">{(l.label??m.tag)+' '+formatPrice(l.price)+(editable&&!dragging?'  ↕':'')}</SvgText>
                {editable?<Circle cx={plotW-10} cy={y} r={dragging?8:6} fill={m.color} fillOpacity={dragging?0.9:0.55}/>:null}
              </React.Fragment>;
            }):null}
            {last?<>
              <Line x1={0} x2={plotW} y1={yLast} y2={yLast} stroke={lastColor} strokeOpacity={0.55} strokeWidth={1}/>
              {!compact?<><Rect x={plotW+2} y={yLast-9} width={58} height={18} rx={4} fill={lastColor}/><SvgText x={plotW+31} y={yLast+3} fill="#06101C" fontSize={8} fontWeight="900" textAnchor="middle">{formatPrice(last.close)}</SvgText></>:null}
            </>:null}
            {!compact?<><Path d={rectsPath(upV)} fill={C.green} fillOpacity={0.45}/><Path d={rectsPath(dnV)} fill={C.red} fillOpacity={0.45}/></>:null}
            {panes.map((p,k)=>{
              const top=yTop(k);
              if(p==='rsi'){
                const r=slice(ind.rsi),yR=(v:number)=>top+SUB_H-(v/100)*SUB_H,lastR=[...r].reverse().find(v=>v!=null);
                return <React.Fragment key="rsi">
                  <Rect x={0} y={top} width={plotW} height={SUB_H} fill="none" stroke={C.border} strokeWidth={0.5}/>
                  <Line x1={0} x2={plotW} y1={yR(70)} y2={yR(70)} stroke={C.red} strokeOpacity={0.5} strokeDasharray="3 3" strokeWidth={0.8}/>
                  <Line x1={0} x2={plotW} y1={yR(30)} y2={yR(30)} stroke={C.green} strokeOpacity={0.5} strokeDasharray="3 3" strokeWidth={0.8}/>
                  <Path d={seriesPath(r,xAt,yR)} stroke="#B28DFF" strokeWidth={1.4} fill="none"/>
                  <SvgText x={4} y={top+10} fill={C.muted} fontSize={8} fontWeight="900">{'RSI 14  '+(lastR!=null?lastR.toFixed(1):'—')}</SvgText>
                </React.Fragment>;
              }
              const m=ind.macd,mm=slice(m.macd),ss=slice(m.signal),hh=slice(m.hist);
              const rg=seriesRange([mm,ss,hh],0,mm.length),mag=rg?Math.max(Math.abs(rg.min),Math.abs(rg.max))||1:1;
              const yM=(v:number)=>top+SUB_H/2-(v/mag)*(SUB_H/2-2);
              const pos:typeof upW=[],neg:typeof upW=[];
              hh.forEach((v,i)=>{if(v==null)return;const y0=yM(0),y1=yM(v),bw=Math.max(1,slot*0.6);(v>=0?pos:neg).push({x:xAt(i)-bw/2,y:Math.min(y0,y1),w:bw,h:Math.max(0.5,Math.abs(y1-y0))})});
              const lastM=[...mm].reverse().find(v=>v!=null);
              return <React.Fragment key="macd">
                <Rect x={0} y={top} width={plotW} height={SUB_H} fill="none" stroke={C.border} strokeWidth={0.5}/>
                <Line x1={0} x2={plotW} y1={yM(0)} y2={yM(0)} stroke={C.muted} strokeOpacity={0.5} strokeWidth={0.6}/>
                <Path d={rectsPath(pos)} fill={C.green} fillOpacity={0.55}/><Path d={rectsPath(neg)} fill={C.red} fillOpacity={0.55}/>
                <Path d={seriesPath(mm,xAt,yM)} stroke="#4DA3FF" strokeWidth={1.3} fill="none"/>
                <Path d={seriesPath(ss,xAt,yM)} stroke={C.amber} strokeWidth={1.1} fill="none"/>
                <SvgText x={4} y={top+10} fill={C.muted} fontSize={8} fontWeight="900">{'MACD 12·26·9  '+(lastM!=null?lastM.toPrecision(3):'—')}</SvgText>
              </React.Fragment>;
            })}
            {!compact?<>
              <SvgText x={Math.max(0,offset)} y={totalH-4} fill={C.muted} fontSize={8} fontWeight="700">{formatClock(view[0]!.time,interval)}</SvgText>
              <SvgText x={plotW/2} y={totalH-4} fill={C.muted} fontSize={8} fontWeight="700" textAnchor="middle">{formatClock(view[Math.floor(n/2)]!.time,interval)}</SvgText>
              <SvgText x={plotW-2} y={totalH-4} fill={C.muted} fontSize={8} fontWeight="700" textAnchor="end">{formatClock(view[n-1]!.time,interval)}</SvgText>
            </>:null}
            {cursor!==null&&view[cursor]?<>
              <Line x1={xAt(cursor)} x2={xAt(cursor)} y1={0} y2={PRICE_H+VOL_H} stroke={C.muted} strokeOpacity={0.7} strokeWidth={1}/>
              <Line x1={0} x2={plotW} y1={yP(view[cursor]!.close)} y2={yP(view[cursor]!.close)} stroke={C.muted} strokeOpacity={0.7} strokeWidth={0.6}/>
            </>:null}
          </Svg>
        </View>:<View style={st.empty}><Text style={st.emptyText}>{state==='error'?(error||'Live candle feed unavailable'):'Loading live candles…'}</Text></View>}
      </View>
      {!compact?<>
        <View style={st.chips}>{INTERVALS.map(i=><PressableScale key={i} accessibilityRole="button" accessibilityState={{selected:interval===i}} onPress={()=>onIntervalChange?.(i)} style={[st.chip,interval===i&&st.chipActive]}><Text style={[st.chipText,interval===i&&{color:C.accent}]}>{i.toUpperCase()}</Text></PressableScale>)}</View>
        <View style={[st.chips,{flexWrap:'wrap'}]}>{INDICATORS.map(i=>{const sel=active.includes(i.id);return <PressableScale key={i.id} accessibilityRole="button" accessibilityLabel={i.label+(sel?' on':' off')} accessibilityState={{selected:sel}} onPress={()=>toggle(i.id)} style={[st.chip,{minWidth:'30%'},sel&&{borderColor:i.color,backgroundColor:C.selBg}]}><Text style={[st.chipText,sel&&{color:i.color}]}>{i.label}</Text></PressableScale>})}
          {zoomed?<PressableScale accessibilityRole="button" onPress={()=>{setVisibleN(DEFAULT_VISIBLE);setPanBack(0)}} style={[st.chip,{minWidth:'30%'}]}><Text style={st.chipText}>RESET VIEW</Text></PressableScale>:null}</View>
        <Text style={st.hint}>Pinch to zoom · two fingers to pan{onLevelChange?' · drag SL / TP lines to edit':''}</Text>
        <View style={st.foot}>
          <Text style={st.footText}>{updatedAt?'Updated '+new Date(updatedAt).toLocaleTimeString():cachedAt!==null?'Saved '+ageLabel(Date.now()-cachedAt):'Waiting for data'} · public exchange data, read-only</Text>
          {state==='error'||error?<PressableScale onPress={refresh} style={st.retry}><Text style={st.retryText}>RETRY</Text></PressableScale>:null}
        </View>
        {error&&state!=='live'&&n>0?<Text style={st.err}>{error}</Text>:null}
      </>:null}
    </View>
  );
  return compact?<PressableScale onPress={onOpen} accessibilityRole="button" accessibilityLabel={'Open '+symbol+' chart'} scaleTo={0.985}>{card}</PressableScale>:card;
}

const st=StyleSheet.create({
  card:{backgroundColor:C.panel,borderRadius:12,padding:14},
  head:{flexDirection:'row',alignItems:'flex-start',justifyContent:'space-between',gap:8},
  titleRow:{flexDirection:'row',alignItems:'center',gap:7},
  dot:{width:8,height:8,borderRadius:4},
  pair:{color:C.text,fontSize:14,fontWeight:'900',flexShrink:1},
  quote:{color:C.muted,fontSize:12,fontWeight:'700'},
  state:{fontSize:11,fontWeight:'900',letterSpacing:0,marginTop:4},
  price:{fontSize:20,fontWeight:'900',fontVariant:['tabular-nums']},
  change:{fontSize:11,fontWeight:'900',marginTop:2},
  ohlc:{color:C.muted,fontSize:12,lineHeight:14,marginTop:8,fontVariant:['tabular-nums']},
  empty:{flex:1,alignItems:'center',justifyContent:'center',padding:12},
  emptyText:{color:C.muted,fontSize:11,textAlign:'center'},
  chips:{flexDirection:'row',gap:6,marginTop:10},
  chip:{flex:1,paddingVertical:8,borderRadius:8,borderWidth:1,borderColor:C.border,alignItems:'center'},
  chipActive:{borderColor:C.primary,backgroundColor:C.selBg},
  chipText:{color:C.muted,fontSize:12,fontWeight:'900'},
  hint:{color:C.muted,fontSize:11,marginTop:8},
  foot:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8,marginTop:6},
  footText:{color:C.muted,fontSize:11,flexShrink:1},
  retry:{paddingHorizontal:12,paddingVertical:6,borderRadius:7,backgroundColor:C.primary},
  retryText:{color:C.text,fontSize:12,fontWeight:'900'},
  err:{color:C.amber,fontSize:12,marginTop:6},
});
