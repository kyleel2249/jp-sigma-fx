import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Animated,Easing,StyleSheet,Text,View,type LayoutChangeEvent} from 'react-native';
import {C} from './theme';
import {PressableScale} from './ui';
import {INTERVALS,MAX_CANDLES,changePercent,formatClock,formatPrice,formatVolume,gridPrices,priceScale,priceToY,sma,type IntervalId,type Venue} from './chartMath';
import {useLiveCandles,type FeedState} from './useLiveCandles';

type Api=(path:string,method?:string,body?:unknown)=>Promise<any>;
type Props={api:Api;venue:Venue;symbol:string;interval:IntervalId;onIntervalChange?:(i:IntervalId)=>void;compact?:boolean;onOpen?:()=>void};

const MA_PERIOD=20;
const STATE_META:Record<FeedState,{label:string;color:string}>={
  live:{label:'LIVE · STREAMING',color:C.green},
  polling:{label:'DELAYED · REFRESH EVERY 15s',color:C.amber},
  connecting:{label:'CONNECTING…',color:C.muted},
  error:{label:'FEED UNAVAILABLE',color:C.red},
};

export function LiveChart({api,venue,symbol,interval,onIntervalChange,compact=false,onOpen}:Props){
  const{candles,state,error,updatedAt,refresh}=useLiveCandles(api,venue,symbol,interval,true);
  const[width,setWidth]=useState(0);
  const[cursor,setCursor]=useState<number|null>(null);
  const[flashUp,setFlashUp]=useState(true);
  const[showMa,setShowMa]=useState(true);
  const pulse=useRef(new Animated.Value(0.35)).current;
  const flash=useRef(new Animated.Value(0)).current;
  const prevClose=useRef<number|null>(null);

  const H=compact?110:230,VOL=compact?0:44,TIME=compact?0:18,AXIS=compact?0:62;
  const plotW=Math.max(0,width-AXIS);
  const n=candles.length,last=n?candles[n-1]!:null;
  const slot=plotW/MAX_CANDLES,offset=(MAX_CANDLES-n)*slot;
  const scale=useMemo(()=>priceScale(candles),[candles]);
  const ma=useMemo(()=>sma(candles,MA_PERIOD),[candles]);
  const maxVol=useMemo(()=>candles.reduce((m,c)=>Math.max(m,c.volume),0),[candles]);
  const shown=cursor!==null&&candles[cursor]?candles[cursor]!:last;
  const change=changePercent(candles);
  const meta=STATE_META[state];

  useEffect(()=>{
    const loop=Animated.loop(Animated.sequence([
      Animated.timing(pulse,{toValue:1,duration:900,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),
      Animated.timing(pulse,{toValue:0.35,duration:900,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),
    ]));
    loop.start();return()=>loop.stop();
  },[pulse]);
  useEffect(()=>{prevClose.current=null;setCursor(null)},[venue,symbol,interval]);
  useEffect(()=>{
    const close=last?.close;
    if(close==null)return;
    const prev=prevClose.current;
    if(prev!=null&&close!==prev){setFlashUp(close>prev);flash.setValue(1);Animated.timing(flash,{toValue:0,duration:700,useNativeDriver:false}).start()}
    prevClose.current=close;
  },[last?.close,flash]);

  const flashColor=flash.interpolate({inputRange:[0,1],outputRange:[C.text,flashUp?C.green:C.red]});
  const pick=(x:number)=>{if(!n||slot<=0)return;setCursor(Math.max(0,Math.min(n-1,Math.floor((x-offset)/slot))))};
  const responder=compact?{}:{
    onStartShouldSetResponder:()=>true,
    onResponderGrant:(e:{nativeEvent:{locationX:number}})=>pick(e.nativeEvent.locationX),
    onResponderMove:(e:{nativeEvent:{locationX:number}})=>pick(e.nativeEvent.locationX),
    onResponderRelease:()=>setCursor(null),
    onResponderTerminate:()=>setCursor(null),
  };
  const lastColor=last&&last.close>=last.open?C.green:C.red;
  const yLast=last?priceToY(last.close,scale,H):0;

  const card=(
    <View style={st.card} accessibilityLabel={'Live candlestick chart '+symbol+' '+(last?formatPrice(last.close):'loading')}>
      <View style={st.head}>
        <View style={{flex:1,minWidth:0}}>
          <View style={st.titleRow}>
            <Animated.View style={[st.dot,{backgroundColor:meta.color,opacity:state==='live'?pulse:1}]}/>
            <Text style={st.pair} numberOfLines={1}>{symbol.replace('USDT','')}<Text style={st.quote}> / USDT PERP · {venue}</Text></Text>
          </View>
          <Text style={[st.state,{color:meta.color}]}>{meta.label}</Text>
        </View>
        <View style={{alignItems:'flex-end'}}>
          <Animated.Text style={[st.price,{color:flashColor}]}>{shown?formatPrice(shown.close):'—'}</Animated.Text>
          {change!==null?<Text style={[st.change,{color:change>=0?C.green:C.red}]}>{change>=0?'▲':'▼'} {Math.abs(change).toFixed(2)}%</Text>:null}
        </View>
      </View>
      {!compact&&shown?<Text style={st.ohlc}>O {formatPrice(shown.open)}  H {formatPrice(shown.high)}  L {formatPrice(shown.low)}  C {formatPrice(shown.close)}  ·  VOL {formatVolume(shown.volume)}  ·  {formatClock(shown.time,interval)}</Text>:null}
      <View onLayout={(e:LayoutChangeEvent)=>setWidth(e.nativeEvent.layout.width)} style={{height:H+VOL+TIME,marginTop:8}} {...responder}>
        {width>0&&n>0?<View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {gridPrices(scale,compact?2:3).map(p=>{const y=priceToY(p,scale,H);return <View key={'g'+p} style={{position:'absolute',left:0,top:y,width:plotW,height:StyleSheet.hairlineWidth,backgroundColor:C.border}}>
            {!compact?<Text style={[st.axis,{left:plotW+6}]}>{formatPrice(p)}</Text>:null}
          </View>})}
          {candles.map((c,i)=>{
            const up=c.close>=c.open,col=up?C.green:C.red,cx=offset+i*slot+slot/2;
            const yH=priceToY(c.high,scale,H),yL=priceToY(c.low,scale,H),yO=priceToY(c.open,scale,H),yC=priceToY(c.close,scale,H);
            const bw=Math.max(1,slot*0.64);
            return <React.Fragment key={c.time}>
              <View style={{position:'absolute',left:cx-0.5,top:yH,width:1,height:Math.max(1,yL-yH),backgroundColor:col}}/>
              <View style={{position:'absolute',left:cx-bw/2,top:Math.min(yO,yC),width:bw,height:Math.max(1.5,Math.abs(yO-yC)),backgroundColor:col,borderRadius:1}}/>
            </React.Fragment>;
          })}
          {!compact&&showMa?ma.map((v,i)=>{
            const prev=i>0?ma[i-1]:null;
            if(v==null||prev==null)return null;
            const x1=offset+(i-1)*slot+slot/2,x2=offset+i*slot+slot/2,y1=priceToY(prev,scale,H),y2=priceToY(v,scale,H);
            const len=Math.hypot(x2-x1,y2-y1);
            return <View key={'m'+candles[i]!.time} style={{position:'absolute',left:(x1+x2)/2-len/2,top:(y1+y2)/2-0.75,width:len,height:1.5,backgroundColor:C.amber,transform:[{rotate:Math.atan2(y2-y1,x2-x1)+'rad'}]}}/>;
          }):null}
          {last?<>
            <View style={{position:'absolute',left:0,top:yLast,width:plotW,height:1,backgroundColor:lastColor,opacity:0.55}}/>
            {!compact?<View style={[st.tag,{left:plotW+2,top:yLast-9,backgroundColor:lastColor}]}><Text style={st.tagText}>{formatPrice(last.close)}</Text></View>:null}
          </>:null}
          {!compact?<View style={{position:'absolute',left:0,top:H+2,width:plotW,height:VOL}}>
            {candles.map((c,i)=>{const h=maxVol>0?Math.max(1,(c.volume/maxVol)*(VOL-4)):1;return <View key={'v'+c.time} style={{position:'absolute',left:offset+i*slot+slot*0.18,bottom:0,width:Math.max(1,slot*0.64),height:h,backgroundColor:c.close>=c.open?C.green:C.red,opacity:0.35}}/>})}
          </View>:null}
          {!compact?<>
            <Text style={[st.time,{left:Math.max(0,offset)}]}>{formatClock(candles[0]!.time,interval)}</Text>
            <Text style={[st.time,{left:plotW/2-22}]}>{formatClock(candles[Math.floor(n/2)]!.time,interval)}</Text>
            <Text style={[st.time,{left:plotW-44}]}>{formatClock(candles[n-1]!.time,interval)}</Text>
          </>:null}
          {cursor!==null&&candles[cursor]?<>
            <View style={{position:'absolute',left:offset+cursor*slot+slot/2-0.5,top:0,width:1,height:H+VOL,backgroundColor:C.muted,opacity:0.7}}/>
            <View style={{position:'absolute',left:0,top:priceToY(candles[cursor]!.close,scale,H),width:plotW,height:StyleSheet.hairlineWidth,backgroundColor:C.muted,opacity:0.7}}/>
          </>:null}
        </View>:<View style={st.empty}><Text style={st.emptyText}>{state==='error'?(error||'Live candle feed unavailable'):'Loading live candles…'}</Text></View>}
      </View>
      {!compact?<>
        <View style={st.chips}>{INTERVALS.map(i=><PressableScale key={i} accessibilityRole="button" accessibilityState={{selected:interval===i}} onPress={()=>onIntervalChange?.(i)} style={[st.chip,interval===i&&st.chipActive]}><Text style={[st.chipText,interval===i&&{color:C.green}]}>{i.toUpperCase()}</Text></PressableScale>)}<PressableScale accessibilityRole="button" accessibilityLabel={'Moving average '+MA_PERIOD+(showMa?' on':' off')} accessibilityState={{selected:showMa}} onPress={()=>setShowMa(v=>!v)} style={[st.chip,showMa&&st.chipMa]}><Text style={[st.chipText,showMa&&{color:C.amber}]}>MA{MA_PERIOD}</Text></PressableScale></View>
        <View style={st.foot}>
          <Text style={st.footText}>{updatedAt?'Updated '+new Date(updatedAt).toLocaleTimeString():'Waiting for data'} · public exchange data, read-only</Text>
          {state==='error'||error?<PressableScale onPress={refresh} style={st.retry}><Text style={st.retryText}>RETRY</Text></PressableScale>:null}
        </View>
        {error&&state!=='live'&&n>0?<Text style={st.err}>{error}</Text>:null}
      </>:null}
    </View>
  );
  return compact?<PressableScale onPress={onOpen} accessibilityRole="button" accessibilityLabel={'Open '+symbol+' chart'} scaleTo={0.985}>{card}</PressableScale>:card;
}

const st=StyleSheet.create({
  card:{backgroundColor:'#0E1627',borderWidth:1,borderColor:'#2B4565',borderRadius:14,padding:12},
  head:{flexDirection:'row',alignItems:'flex-start',justifyContent:'space-between',gap:8},
  titleRow:{flexDirection:'row',alignItems:'center',gap:7},
  dot:{width:8,height:8,borderRadius:4},
  pair:{color:C.text,fontSize:14,fontWeight:'900',flexShrink:1},
  quote:{color:C.muted,fontSize:9,fontWeight:'700'},
  state:{fontSize:8,fontWeight:'900',letterSpacing:.6,marginTop:4},
  price:{fontSize:20,fontWeight:'900',fontVariant:['tabular-nums']},
  change:{fontSize:10,fontWeight:'900',marginTop:2},
  ohlc:{color:C.muted,fontSize:9,lineHeight:14,marginTop:8,fontVariant:['tabular-nums']},
  axis:{position:'absolute',top:-7,color:C.muted,fontSize:8,fontWeight:'700',fontVariant:['tabular-nums']},
  tag:{position:'absolute',width:60,height:18,borderRadius:4,alignItems:'center',justifyContent:'center'},
  tagText:{color:'#06101C',fontSize:8,fontWeight:'900',fontVariant:['tabular-nums']},
  time:{position:'absolute',bottom:0,color:C.muted,fontSize:8,fontWeight:'700'},
  empty:{flex:1,alignItems:'center',justifyContent:'center',padding:12},
  emptyText:{color:C.muted,fontSize:11,textAlign:'center'},
  chips:{flexDirection:'row',gap:6,marginTop:10},
  chip:{flex:1,paddingVertical:8,borderRadius:8,borderWidth:1,borderColor:C.border,alignItems:'center'},
  chipActive:{borderColor:C.green,backgroundColor:'#12382F'},
  chipMa:{borderColor:C.amber,backgroundColor:'#3A2E14'},
  chipText:{color:C.muted,fontSize:10,fontWeight:'900'},
  foot:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8,marginTop:8},
  footText:{color:'#65738B',fontSize:8,flexShrink:1},
  retry:{paddingHorizontal:12,paddingVertical:6,borderRadius:7,backgroundColor:'#17664F'},
  retryText:{color:C.text,fontSize:9,fontWeight:'900'},
  err:{color:C.amber,fontSize:10,marginTop:6},
});
