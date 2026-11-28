import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ActivityIndicator,Alert,Animated,Easing,Pressable,SafeAreaView,ScrollView,StatusBar,StyleSheet,Switch,Text,TextInput,View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getApp,getApps,initializeApp} from 'firebase/app';
import {createUserWithEmailAndPassword,getAuth,getReactNativePersistence,initializeAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut,type User} from 'firebase/auth';
import {StatusBar as ExpoStatusBar} from 'expo-status-bar';
const C={bg:'#080D18',panel:'#111A2B',border:'#243149',text:'#F3F6FC',muted:'#91A0B8',green:'#38D996',amber:'#F4B860',red:'#FF667A'};
const cfg={apiKey:process.env.EXPO_PUBLIC_FIREBASE_API_KEY,authDomain:process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,projectId:process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,appId:process.env.EXPO_PUBLIC_FIREBASE_APP_ID};
const firebaseConfigured=Boolean(cfg.apiKey&&cfg.authDomain&&cfg.projectId);
const firebaseOptions={apiKey:cfg.apiKey??'',authDomain:cfg.authDomain??'',projectId:cfg.projectId??'',...(cfg.appId?{appId:cfg.appId}:{})};
const app=firebaseConfigured?(getApps().length?getApp():initializeApp(firebaseOptions)):null;
const auth=app?(()=>{try{return initializeAuth(app,{persistence:getReactNativePersistence(AsyncStorage)})}catch{return getAuth(app)}})():null;
const API=(process.env.EXPO_PUBLIC_API_BASE_URL??'https://jp-sigma-fx-api.incdisplay.workers.dev').replace(/\/+$/,'');
type Controls={global?:{enabled:boolean;emergency_stop:boolean;reason?:string};strategies:Array<{strategy_id:string;enabled:boolean;implemented:boolean}>;account?:{mode:string;demo_balance:string;demo_equity:string;daily_realized_pnl:string};risk?:Record<string,string|number>};
type LiveStatus={activeMode:string;demoAvailable:boolean;liveAvailable:boolean;liveOrderExecutionEnabled:boolean;ownerAllowed:boolean;environment:string;exchanges:Array<{venue:string;credentialsConfigured:boolean;connected:boolean;lastVerifiedAt:string|null;lastErrorCode:string|null;testnetExecutionAuthorized:boolean;testnetAuthorizationExpiresAt:string|null}>;note:string};
type Position={id:string;symbol:string;side:string;quantity:string;entry_price:string;stop_price:string};
type MarketInstrument={venue:"BINANCE"|"BITGET";symbol:string;baseAsset:string;quoteAsset:string;contractType:string;status:string;quantityStep:string|null;priceTick:string|null;maximumLeverage:string|null;selected?:number};
type ProviderStatus={provider:string;label:string;status:string;configured:boolean;capabilities:string[];note?:string};
type IntelligenceSource={provider:string;category:string;status:string;reason?:string;data?:unknown};
type MarketTick={provider:string;symbol:string;price_i:number;bid_i:number|null;ask_i:number|null;event_time:string;received_at:string;ageMs:number};
type Candle={time:number;open:string;high:string;low:string;close:string;volume:string};
type CandleResponse={venue:"BINANCE"|"BITGET";symbol:string;interval:string;candles:Candle[];source:string;fetchedAt:string;stale:boolean};
type IntelligenceOverview={symbol:string;generatedAt:string;marketTicks:Array<{venue:string;symbol:string;price_i:number;bid_i:number|null;ask_i:number|null;event_time:string}>;sources:IntelligenceSource[];note:string};
function summarizeSource(provider:string,category:string,data:unknown):string[]{
 const root=data as any;
 if(provider==='COINGECKO'){const coin=Object.values(root??{})[0] as any;return coin?[`USD price: ${Number(coin.usd).toLocaleString(undefined,{maximumFractionDigits:6})}`,...(Number.isFinite(Number(coin.usd_24h_change))?[`24h change: ${Number(coin.usd_24h_change).toFixed(2)}%`]:[])]:['No price fields returned'];}
 if(provider==='COINMARKETCAP'){const coin=Object.values(root?.data??{})[0] as any;const q=coin?.[0]?.quote?.USD??coin?.quote?.USD;return q?[`USD price: ${Number(q.price).toLocaleString(undefined,{maximumFractionDigits:6})}`,`24h change: ${Number(q.percent_change_24h).toFixed(2)}%`]:['No quote fields returned'];}
 if(provider==='FRED'){const rows=Array.isArray(root?.observations)?root.observations.slice(0,3):[];return rows.map((x:any)=>`${x.date}: ${x.value==='.'?'not published':x.value}%`);}
 if(provider==='ALPHAVANTAGE'&&category.includes('FX')){const series=Object.entries(root??{}).find(([k,v])=>k.includes('Time Series')&&v&&typeof v==='object')?.[1] as any;return Object.entries(series??{}).slice(0,3).map(([date,v]:any)=>`${date}: close ${v?.['4. close']??'—'}`);}
 const arrays:any[]=[];const walk=(v:any,depth=0)=>{if(depth>5||v==null)return;if(Array.isArray(v)){arrays.push(v);return;}if(typeof v==='object')for(const child of Object.values(v))walk(child,depth+1);};walk(root);
 const records=arrays.find(a=>a.length&&typeof a[0]==='object')??[];
 return records.slice(0,4).map((item:any)=>{const headline=item.headline??item.title??item.name??item.event_name??item.eventName??'Market update';const date=item.datetime??item.time_published??item.date??item.date_event??item.startDate;const summary=item.summary??item.description??item.content??'';const source=item.source??item.domain;return [String(headline).slice(0,150),date?String(date).slice(0,24):'',source?String(source).slice(0,45):'',summary?String(summary).slice(0,180):''].filter(Boolean).join(' · ');});
}
function accountModeIsLive(status:LiveStatus|null){return status?.activeMode==='LIVE'}
function Button({title,onPress,danger=false,disabled=false}:{title:string;onPress:()=>void;danger?:boolean;disabled?:boolean}){return <Pressable disabled={disabled} onPress={onPress} style={[s.button,danger&&s.danger,disabled&&{opacity:.45}]}><Text style={s.buttonText}>{title}</Text></Pressable>}
function Metric({label,value}:{label:string;value:string}){return <View style={s.metric}><Text style={s.muted}>{label}</Text><Text style={s.value}>{value}</Text></View>}
export default function App(){
 const[user,setUser]=useState<User|null>(null),[authReady,setAuthReady]=useState(false);
 const pulse=useRef(new Animated.Value(0.35)).current;
 useEffect(()=>{const animation=Animated.loop(Animated.sequence([Animated.timing(pulse,{toValue:1,duration:1100,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),Animated.timing(pulse,{toValue:0.35,duration:1100,easing:Easing.inOut(Easing.ease),useNativeDriver:true})]));animation.start();return()=>animation.stop()},[pulse]);
 const[activeTab,setActiveTab]=useState<'home'|'markets'|'trade'|'ai'|'safety'>('home');
 const[email,setEmail]=useState(''),[password,setPassword]=useState(''),[register,setRegister]=useState(false),[showPassword,setShowPassword]=useState(false);
 const[busy,setBusy]=useState(false),[error,setError]=useState('');
 const[controls,setControls]=useState<Controls|null>(null),[positions,setPositions]=useState<Position[]>([]);
 const[liveStatus,setLiveStatus]=useState<LiveStatus|null>(null);
 const[market,setMarket]=useState<{provider:string;connected:boolean;feeds?:Array<{venue:string;symbol:string;status:string;ageMs:number|null}>;ticks:MarketTick[]}|null>(null);
 const[marketInstruments,setMarketInstruments]=useState<MarketInstrument[]>([]),[watchlist,setWatchlist]=useState<MarketInstrument[]>([]);
 const[marketVenue,setMarketVenue]=useState<"BINANCE"|"BITGET">("BINANCE"),[marketSearch,setMarketSearch]=useState(""),[marketSelected,setMarketSelected]=useState<MarketInstrument|null>(null);
 const[chartVenue,setChartVenue]=useState<"BINANCE"|"BITGET">("BINANCE"),[chartSymbol,setChartSymbol]=useState("BTCUSDT"),[chartInterval,setChartInterval]=useState("1m"),[candles,setCandles]=useState<CandleResponse|null>(null),[chartError,setChartError]=useState("");
 const[aiStatus,setAiStatus]=useState<{enabled:boolean;configured:Array<{provider:string;model:string}>;remaining:number;dailyLimit:number}|null>(null);
 const[dataProviders,setDataProviders]=useState<ProviderStatus[]>([]);
 const[intelSymbol,setIntelSymbol]=useState('BTCUSDT');
 const[intelligence,setIntelligence]=useState<IntelligenceOverview|null>(null);
 const[aiQuestion,setAiQuestion]=useState('Review the current short-term market structure and identify what would invalidate the bias.');
 const[aiResult,setAiResult]=useState<{provider:string;model:string;answer:string;fallbackUsed:boolean;disclaimer:string}|null>(null);
 const[agentCycle,setAgentCycle]=useState<{status:string;reason?:string;signals?:Array<{strategy:string;symbol:string;venue:string;side:string;confidence:number}>;orders?:Array<{status:string;strategy?:string;symbol?:string;venue?:string;reason?:string}>;note?:string}|null>(null);
 const api=useCallback(async(path:string,method='GET',body?:unknown)=>{
  if(!user)throw new Error('Sign in required');
  if(!API)throw new Error('EXPO_PUBLIC_API_BASE_URL is not configured');
  const token=await user.getIdToken();
  const response=await fetch(API+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.reason??data.error??('API error '+response.status));
  return data;
 },[user]);
 const refresh=useCallback(async()=>{
  if(!user)return;
  const [c,p,m,a,d,l,binanceCatalog,bitgetCatalog,w]=await Promise.all([api('/v1/controls'),api('/v1/demo/positions'),api('/v1/market/snapshot'),api('/v1/ai/status'),api('/v1/data/status'),api('/v1/live/status'),api('/v1/market/instruments?venue=BINANCE&limit=500&status=TRADABLE'),api('/v1/market/instruments?venue=BITGET&limit=500&status=TRADABLE'),api('/v1/market/watchlist')]);
  setControls(c);setPositions(p.positions??[]);setMarket(m);setAiStatus(a);setDataProviders(d.providers??[]);setLiveStatus(l);
  setMarketInstruments([...(binanceCatalog.instruments??[]),...(bitgetCatalog.instruments??[])]);setWatchlist(w.watchlist??[]);
 },[api,user]);
 useEffect(()=>{if(!auth){setAuthReady(true);return}return onAuthStateChanged(auth,u=>{setUser(u);setAuthReady(true)})},[]);
 useEffect(()=>{if(user){setBusy(true);refresh().catch(e=>setError(e.message)).finally(()=>setBusy(false))}else{setControls(null);setPositions([]);setDataProviders([]);setMarketInstruments([]);setWatchlist([]);setMarketSelected(null)}},[user,refresh]);
  const loadCandles=useCallback(async()=>{
   if(!user)return;
   setChartError('');
   try{const result=await api('/v1/market/candles?venue='+chartVenue+'&symbol='+chartSymbol+'&interval='+chartInterval+'&limit=60') as CandleResponse;setCandles(result);}
   catch(e){setCandles(null);setChartError(e instanceof Error?e.message:'Live candle feed unavailable');}
  },[api,user,chartVenue,chartSymbol,chartInterval]);
  useEffect(()=>{if(!user)return;void loadCandles();const timer=setInterval(()=>void loadCandles(),60_000);return()=>clearInterval(timer)},[user,loadCandles]);
  useEffect(()=>{if(!user)return;const timer=setInterval(()=>{void api('/v1/market/snapshot').then(setMarket).catch(()=>undefined)},15_000);return()=>clearInterval(timer)},[user,api]);
 async function authenticate(){if(!auth)return;setBusy(true);setError('');try{if(register)await createUserWithEmailAndPassword(auth,email.trim(),password);else await signInWithEmailAndPassword(auth,email.trim(),password)}catch(e){setError(e instanceof Error?e.message:'Authentication failed')}finally{setBusy(false)}}
 async function action(fn:()=>Promise<unknown>){setBusy(true);setError('');try{await fn();await refresh()}catch(e){setError(e instanceof Error?e.message:'Request failed')}finally{setBusy(false)}}
 if(!authReady)return <SafeAreaView style={s.safe}><ActivityIndicator color={C.green}/></SafeAreaView>;
 if(!firebaseConfigured||!auth)return <SafeAreaView style={s.safe}><View style={s.authPage}><Text style={s.brand}>JP SIGMA <Text style={{color:C.green}}>FX</Text></Text><Text style={s.section}>FIREBASE CONFIGURATION REQUIRED</Text><Text style={s.muted}>Set the Expo public Firebase values and API URL in the mobile environment before signing in. The app intentionally does not expose an unauthenticated dashboard.</Text></View></SafeAreaView>;
 if(!user)return <SafeAreaView style={s.safe}><StatusBar barStyle="light-content"/><ExpoStatusBar style="light"/><View style={s.authPage}><Text style={s.eyebrow}>AUTONOMOUS SCALPING PLATFORM</Text><Text style={s.brand}>JP SIGMA <Text style={{color:C.green}}>FX</Text></Text><Text style={s.section}>{register?'CREATE ACCOUNT':'SIGN IN'}</Text><TextInput value={email} onChangeText={setEmail} placeholder="Email address" placeholderTextColor={C.muted} autoCapitalize="none" keyboardType="email-address" style={s.input}/><View style={s.passwordRow}><TextInput value={password} onChangeText={setPassword} placeholder="Password" placeholderTextColor={C.muted} secureTextEntry={!showPassword} autoCapitalize="none" autoCorrect={false} textContentType={register?"newPassword":"password"} style={s.passwordInput}/><Pressable accessibilityRole="button" accessibilityLabel={showPassword?"Hide password":"Show password"} accessibilityState={{selected:showPassword}} onPress={()=>setShowPassword(v=>!v)} style={s.passwordToggle}><Text style={s.passwordToggleText}>{showPassword?"HIDE":"SHOW"}</Text></Pressable></View>{error?<Text style={s.error}>{error}</Text>:null}<Button title={busy?'PLEASE WAIT':register?'CREATE ACCOUNT':'SIGN IN'} onPress={()=>void authenticate()} disabled={busy||!email||password.length<6}/><Pressable onPress={()=>{setRegister(!register);setError('')}}><Text style={s.link}>{register?'Already registered? Sign in':'New here? Create an account'}</Text></Pressable></View></SafeAreaView>;
 const global=controls?.global,enabledStrategies=controls?.strategies?.filter(x=>x.enabled&&x.implemented).length??0;
 const visibleMarkets=marketInstruments.filter(item=>item.venue===marketVenue&&(marketSearch.trim()===""||item.symbol.includes(marketSearch.trim().toUpperCase())||item.baseAsset.includes(marketSearch.trim().toUpperCase()))).slice(0,40);
 return <SafeAreaView style={s.safe}><StatusBar barStyle="light-content"/><ExpoStatusBar style="light"/><View style={s.safetyStrip}><View style={{flex:1}}><Text style={[s.safetyTitle,global?.emergency_stop&&{color:C.red}]}>{global?.emergency_stop?'EMERGENCY STOP ACTIVE':'PROTECTION CONTROL'}</Text><Text style={s.muted}>{global?.emergency_stop?'New entries are blocked by the server.':'Emergency stop remains accessible on every tab.'}</Text></View><Button title={global?.emergency_stop?'STOP ACTIVE':'STOP BOT'} danger onPress={()=>{if(!global?.emergency_stop)Alert.alert('Activate emergency stop?','This immediately blocks new entries and disables strategy agents.',[{text:'Cancel',style:'cancel'},{text:'Activate',style:'destructive',onPress:()=>void action(()=>api('/v1/controls/emergency-stop','POST',{reason:'mobile_persistent_emergency_stop'}))}])}} disabled={busy||Boolean(global?.emergency_stop)}/></View><ScrollView contentContainerStyle={s.page}>
 <View style={s.head}><View><Text style={s.eyebrow}>AUTONOMOUS SCALPING PLATFORM</Text><Text style={s.brand}>JP SIGMA <Text style={{color:C.green}}>FX</Text></Text></View><Text style={s.pill}>DEMO MODE</Text></View>
 <View style={s.notice}><Text style={{color:C.amber,fontWeight:'900',fontSize:11}}>DEMO ENVIRONMENT</Text><Text style={s.muted}>Authenticated backend controls are active. Demo orders use simulated fills and do not reach an exchange.</Text></View>
 {error?<Text style={s.error}>{error}</Text>:null}
 
 {activeTab==='home'&&<>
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
  <View style={[s.metric,s.metricAccent]}><Text style={s.muted}>Account equity</Text><Text style={s.value}>{controls?.account?.demo_equity?Number(controls.account.demo_equity).toFixed(2):'—'}</Text><Text style={s.metricHint}>DEMO · QUOTE CURRENCY</Text></View>
  <View style={[s.metric,s.metricAccentTeal]}><Text style={s.muted}>Demo balance</Text><Text style={s.value}>{controls?.account?.demo_balance?Number(controls.account.demo_balance).toFixed(2):'—'}</Text><Text style={s.metricHint}>AVAILABLE ACCOUNT VALUE</Text></View>
  <View style={[s.metric,s.metricAccentPurple]}><Text style={s.muted}>Today's net P&L</Text><Text style={[s.value,{color:Number(controls?.account?.daily_realized_pnl??0)>=0?C.green:C.red}]}>{controls?.account?.daily_realized_pnl?Number(controls.account.daily_realized_pnl).toFixed(2):'0.00'}</Text><Text style={s.metricHint}>REALIZED · NET</Text></View>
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
  {['BTCUSDT','SOPHUSDT','XAUTUSDT'].map((symbol,index)=>{const tick=market?.ticks?.find(t=>t.symbol===symbol);const value=tick?.price?Number(tick.price).toLocaleString(undefined,{maximumFractionDigits:8}):'—';const fresh=Boolean(tick&&Date.now()-Date.parse(tick.event_time)>=0&&Date.now()-Date.parse(tick.event_time)<=15000);return <Pressable key={symbol} onPress={()=>setActiveTab('markets')} style={s.watchRow}><View style={s.watchSymbol}><View style={[s.watchBadge,{backgroundColor:['#183A58','#17483D','#4A355A'][index]}]}><Text style={s.watchBadgeText}>{['₿','S','Au'][index]}</Text></View><View style={{flex:1}}><Text style={s.label}>{symbol.replace('USDT','')} <Text style={s.watchQuote}>/ USDT PERP</Text></Text><Text style={s.muted}>{tick?.provider??'Market feed'} · {fresh?'FRESH':'WAITING FOR LIVE TICK'}</Text></View></View><View style={{alignItems:'flex-end'}}><Text style={s.watchPrice}>{value}</Text><Text style={[s.watchFresh,{color:fresh?C.green:C.amber}]}>{fresh?'● LIVE':'○ NO TICK'}</Text></View></Pressable>})}
  <Pressable onPress={()=>setActiveTab('markets')} style={s.watchMore}><Text style={s.watchMoreText}>OPEN MARKETS & MANAGE WATCHLIST  →</Text></Pressable>
 </View>
 <Text style={s.section}>QUICK ACCESS</Text>
 <View style={s.quickGrid}>
  {[{title:'TRADE',sub:'Agents & execution',icon:'⇄',color:'#2455A6',tab:'trade' as const},{title:'MARKETS',sub:'Pairs & live charts',icon:'◈',color:'#087C70',tab:'markets' as const},{title:'AI INSIGHTS',sub:'Research & analysis',icon:'✧',color:'#6844A5',tab:'ai' as const},{title:'SAFETY',sub:'Risk & protection',icon:'⬡',color:'#A45A25',tab:'safety' as const}].map(item=><Pressable key={item.tab} accessibilityRole="button" onPress={()=>setActiveTab(item.tab)} style={[s.quickButton,{backgroundColor:item.color}]}><View style={s.quickButtonTop}><Text style={s.quickIcon}>{item.icon}</Text><Text style={s.quickArrow}>↗</Text></View><Text style={s.quickTitle}>{item.title}</Text><Text style={s.quickSub}>{item.sub}</Text></Pressable>)}
 </View>
 <Button title={busy?'REFRESHING…':'REFRESH DASHBOARD'} onPress={()=>void action(async()=>{})} disabled={busy}/>
 <Pressable onPress={()=>void signOut(auth)}><Text style={s.link}>Sign out · {user.email??user.uid}</Text></Pressable>
 <Text style={s.footer}>JP SIGMA FX • v0.2.0 • DEMO-FIRST</Text>
 </>}
 {activeTab==='trade'&&<>
 <Text style={s.section}>ACCOUNT MODE · DEMO & LIVE</Text><View style={s.panel}>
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
 <Text style={s.section}>DEMO AGENT ORCHESTRATION</Text><View style={s.panel}>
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
 <Text style={s.section}>PERSISTENT OPERATIONS CONTROL</Text><View style={s.panel}>
 <View style={s.control}><View style={s.copy}><Text style={s.label}>Activate all implemented agents</Text><Text style={s.muted}>Server-persisted global control</Text></View><Switch value={Boolean(global?.enabled)} disabled={busy||Boolean(global?.emergency_stop)} onValueChange={v=>void action(()=>api('/v1/controls/global','PUT',{enabled:v,reason:'mobile_global_switch'}))} trackColor={{true:'#197A5B'}}/></View>
 <View style={s.control}><View style={s.copy}><Text style={s.label}>Emergency stop</Text><Text style={s.muted}>Disables new entries and all strategy agents</Text></View><Switch value={Boolean(global?.emergency_stop)} disabled={busy||Boolean(global?.emergency_stop)} onValueChange={v=>{if(v)Alert.alert('Activate emergency stop?','This will immediately block new entries.',[{text:'Cancel',style:'cancel'},{text:'Activate',style:'destructive',onPress:()=>void action(()=>api('/v1/controls/emergency-stop','POST',{reason:'mobile_emergency_stop'}))}])}} trackColor={{true:'#8E3040'}}/></View>
 </View>
 <Text style={s.section}>STRATEGY AGENTS</Text><View style={s.panel}>{controls?.strategies?.map(st=><View key={st.strategy_id} style={s.control}><View style={s.copy}><Text style={s.label}>{st.strategy_id.toUpperCase().replace('-',' ')}</Text><Text style={s.muted}>{st.implemented?'Available':'Not yet implemented'}</Text></View><Switch value={st.enabled} disabled={!st.implemented||busy||Boolean(global?.emergency_stop)} onValueChange={v=>void action(()=>api('/v1/controls/strategies/'+st.strategy_id,'PUT',{enabled:v}))} trackColor={{true:'#197A5B'}}/></View>)}</View>
 <Text style={s.section}>OPEN DEMO POSITIONS</Text><View style={s.panel}>{positions.length===0?<Text style={s.muted}>No open Demo positions.</Text>:positions.map(p=><View key={p.id} style={s.position}><View><Text style={s.label}>{p.symbol} · {p.side}</Text><Text style={s.muted}>Qty {p.quantity} · Entry {p.entry_price} · Stop {p.stop_price}</Text></View><Button title="CLOSE" danger onPress={()=>void action(()=>api('/v1/demo/positions/'+p.id+'/close','POST',{}))} disabled={busy}/></View>)}</View>
 </>}
 {activeTab==='markets'&&<>
 <Text style={s.section}>MARKET DATA & SERVICES</Text><View style={s.panel}><View style={s.row}><Text style={s.label}>Market provider</Text><Text style={s.status}>{market?.connected?'CONNECTED':market?.provider==='not_configured'?'NOT CONFIGURED':'STALE / OFFLINE'}</Text></View>{market?.feeds?.map(f=><View style={s.row} key={f.venue+'-'+f.symbol}><Text style={s.label}>{f.venue} · {f.symbol} PERPETUAL</Text><Text style={[s.status,f.status!=='FRESH'&&{color:C.red}]}>{f.status}</Text></View>)}<View style={s.row}><Text style={s.label}>Latest market snapshots</Text><Text style={s.status}>{String(market?.ticks?.length??0)}</Text></View><View style={s.row}><Text style={s.label}>API connection</Text><Text style={s.status}>AUTHENTICATED</Text></View></View>
 <Text style={s.section}>ALL PERPETUAL FUTURES MARKETS</Text><View style={s.panel}>
  <Text style={s.muted}>Synced active USDT-margined perpetual contracts from both exchanges. Search and select any pair, then add it to your market-data watchlist.</Text>
  <View style={{flexDirection:'row',gap:8,marginVertical:10}}>{(["BINANCE","BITGET"] as const).map(v=><Pressable key={v} onPress={()=>{setMarketVenue(v);setMarketSelected(null)}} style={{flex:1,padding:11,borderRadius:8,borderWidth:1,borderColor:marketVenue===v?C.green:C.border,backgroundColor:marketVenue===v?'#12382F':'transparent'}}><Text style={{color:marketVenue===v?C.green:C.muted,textAlign:'center',fontSize:11,fontWeight:'900'}}>{v}</Text></Pressable>)}</View>
  <TextInput value={marketSearch} onChangeText={setMarketSearch} placeholder="Search symbol or asset (e.g. ETH, SOL, XRP)" placeholderTextColor={C.muted} autoCapitalize="characters" style={s.input}/>
  <Text style={s.muted}>{marketInstruments.filter(i=>i.venue===marketVenue).length} contracts loaded · {marketInstruments.filter(i=>i.venue===marketVenue&&i.status===(marketVenue==='BINANCE'?'TRADING':'normal')).length} currently tradable</Text>
  {visibleMarkets.map(item=><Pressable key={item.venue+'-'+item.symbol} onPress={()=>{setMarketSelected(item);setChartVenue(item.venue);setChartSymbol(item.symbol)}} style={{paddingVertical:10,borderTopWidth:1,borderTopColor:C.border,flexDirection:'row',justifyContent:'space-between',alignItems:'center',backgroundColor:marketSelected?.venue===item.venue&&marketSelected?.symbol===item.symbol?'#14283A':'transparent'}}>
   <View style={{flex:1}}><Text style={s.label}>{item.symbol}{watchlist.some(w=>w.venue===item.venue&&w.symbol===item.symbol)?' · WATCHING':''}</Text><Text style={s.muted}>{item.baseAsset}/USDT · step {item.quantityStep??'—'} · tick {item.priceTick??'—'}</Text></View><Text style={[s.status,item.status!==(marketVenue==='BINANCE'?'TRADING':'normal')&&{color:C.amber}]}>{item.status.toUpperCase()}</Text>
  </Pressable>)}
  {visibleMarkets.length===0?<Text style={s.muted}>No matching contracts. Try another search.</Text>:null}
  {marketSelected?<View style={{borderTopWidth:1,borderTopColor:C.border,paddingTop:10,marginTop:8}}><Text style={s.label}>SELECTED: {marketSelected.venue} · {marketSelected.symbol}</Text><Button title={busy?'SYNCING…':'ADD SELECTED PAIR TO WATCHLIST'} onPress={()=>void action(()=>api('/v1/market/watchlist','POST',{venue:marketSelected.venue,symbol:marketSelected.symbol,enabled:true}))} disabled={busy||watchlist.some(w=>w.venue===marketSelected.venue&&w.symbol===marketSelected.symbol)||watchlist.length>=3||marketSelected.status!==(marketSelected.venue==='BINANCE'?'TRADING':'normal')}/></View>:null}
  <Text style={[s.label,{marginTop:14}]}>ACTIVE WATCHLIST · {watchlist.length}/3</Text>
  {watchlist.map(item=><View key={item.venue+'-'+item.symbol} style={s.row}><View style={{flex:1}}><Text style={s.label}>{item.venue} · {item.symbol}</Text><Text style={s.muted}>Selected market feed</Text></View><Button title="REMOVE" danger disabled={busy} onPress={()=>void action(()=>api('/v1/market/watchlist','POST',{venue:item.venue,symbol:item.symbol,enabled:false}))}/></View>)}
  {watchlist.length===0?<Text style={s.muted}>No custom pairs selected. The original BTC, SOPH and XAUT feeds remain as defaults.</Text>:null}
  <Text style={s.muted}>Catalogue syncs automatically every six hours. Selected quote feeds update about every 30 seconds to protect the free-tier database. Selection does not place orders.</Text>
  </View>
 </>}
 {activeTab==='ai'&&<>
 <Text style={s.section}>MARKET INTELLIGENCE PROVIDERS</Text><View style={s.panel}>{dataProviders.map(p=><View key={p.provider} style={s.control}><View style={s.copy}><Text style={s.label}>{p.label}</Text><Text style={s.muted}>{p.capabilities.join(' · ')}</Text>{p.note?<Text style={s.muted}>{p.note}</Text>:null}</View><Text style={[s.status,(p.status==='NOT_CONFIGURED'||p.status==='SAFE_MANUAL_SETUP'||p.status==='ADAPTER_PENDING')&&{color:C.amber}]}>{p.status.replace(/_/g,' ')}</Text></View>)}</View>
 <Text style={s.section}>LIVE MARKET INTELLIGENCE</Text><View style={s.panel}>
 <Text style={s.muted}>On-demand snapshots from configured data providers. Select an instrument and request a fresh multi-source overview.</Text>
 <View style={{flexDirection:'row',gap:8,marginVertical:12}}>{(['BTCUSDT','SOPHUSDT','XAUTUSDT'] as const).map(symbol=><Pressable key={symbol} onPress={()=>{setIntelSymbol(symbol);setIntelligence(null)}} style={{flex:1,padding:10,borderRadius:8,borderWidth:1,borderColor:intelSymbol===symbol?C.green:C.border,backgroundColor:intelSymbol===symbol?'#12382F':'transparent'}}><Text style={{color:intelSymbol===symbol?C.green:C.muted,textAlign:'center',fontSize:10,fontWeight:'900'}}>{symbol.replace('USDT','')}</Text></Pressable>)}</View>
 <Button title={busy?'LOADING SOURCES…':'LOAD INTELLIGENCE OVERVIEW'} onPress={()=>void action(async()=>{const result=await api('/v1/intelligence/overview?symbol='+intelSymbol);setIntelligence(result)})} disabled={busy}/>
 {intelligence?<View style={{marginTop:10}}>
 <Text style={s.label}>{intelligence.symbol} · UPDATED {new Date(intelligence.generatedAt).toLocaleTimeString()}</Text>
 {intelligence.marketTicks.map(t=><Text key={t.venue+'-'+t.symbol} style={s.muted}>{t.venue} market feed · {t.event_time} · price {(t.price_i/10000000000).toFixed(6)}</Text>)}
 {intelligence.sources.map(source=><View key={source.provider+'-'+source.category} style={{paddingVertical:11,borderTopWidth:1,borderTopColor:C.border}}>
 <View style={s.row}><Text style={s.label}>{source.category}</Text><Text style={[s.status,source.status!=='AVAILABLE'&&{color:C.amber}]}>{source.status.replace(/_/g,' ')}</Text></View>
 {source.status==='AVAILABLE'?summarizeSource(source.provider,source.category,source.data).map((line,j)=><Text key={j} style={[s.muted,{color:C.text,lineHeight:18,marginTop:6}]}>{line}</Text>):<Text style={s.muted}>{source.reason??'Add the provider API key in Cloudflare Worker secrets to enable this feed.'}</Text>}
 </View>)}
 <Text style={s.muted}>{intelligence.note}</Text>
 <Button title={aiStatus?.enabled?'ASK AI TO EXPLAIN THESE FINDINGS':'LLM ANALYSIS NOT ENABLED'} onPress={()=>void action(async()=>{const context=intelligence.sources.filter(source=>source.status==='AVAILABLE').map(source=>source.category+': '+summarizeSource(source.provider,source.category,source.data).join('; ')).join('\\n').slice(0,850);const result=await api('/v1/ai/analyze','POST',{task:'MARKET_REVIEW',venue:'BINANCE',symbol:intelSymbol,question:('Explain these supplemental intelligence findings in plain language, separate facts from interpretation, and state limitations. '+context).slice(0,1200)});setAiResult(result)})} disabled={busy||!aiStatus?.enabled||!intelligence.marketTicks.some(t=>t.venue==='BINANCE'&&Date.now()-Date.parse(t.event_time)>=0&&Date.now()-Date.parse(t.event_time)<=15000)}/>
 </View>:null}
 </View>
 <Text style={s.section}>LLM ANALYSIS ASSISTANT</Text><View style={s.panel}>
 <View style={s.row}><Text style={s.label}>LLM service</Text><Text style={[s.status,!aiStatus?.enabled&&{color:C.amber}]}>{aiStatus?.enabled?'ENABLED':'DISABLED'}</Text></View>
 <View style={s.row}><Text style={s.label}>Configured providers</Text><Text style={s.status}>{aiStatus?.configured?.map(p=>p.provider).join(', ')||'NONE'}</Text></View>
 <View style={s.row}><Text style={s.label}>Daily requests remaining</Text><Text style={s.status}>{aiStatus?aiStatus.remaining+'/'+aiStatus.dailyLimit:'—'}</Text></View>
 <Text style={s.muted}>Analysis-only. Models cannot place orders or override risk controls. Provider calls may incur charges.</Text>
 <TextInput value={aiQuestion} onChangeText={setAiQuestion} placeholder="Ask for a market review…" placeholderTextColor={C.muted} multiline style={[s.input,{minHeight:74,marginTop:12,textAlignVertical:'top'}]}/>
 <Button title={busy?'PLEASE WAIT':aiStatus?.enabled?marketSelected?'ANALYZE '+marketSelected.symbol+' · '+marketVenue:'SELECT A MARKET PAIR FIRST':'LLM NOT ENABLED'} onPress={()=>void action(async()=>{if(!marketSelected)throw new Error('Select a perpetual pair first');const result=await api('/v1/ai/analyze','POST',{task:'MARKET_REVIEW',venue:marketSelected.venue,symbol:marketSelected.symbol,question:aiQuestion});setAiResult(result)})} disabled={busy||!aiStatus?.enabled||!aiStatus?.configured?.length||!marketSelected||!market?.feeds?.some(f=>f.venue===marketSelected.venue&&f.symbol===marketSelected.symbol&&f.status==='FRESH')}/>
 {aiResult?<View style={{borderTopWidth:1,borderTopColor:C.border,paddingTop:12,marginTop:8}}><Text style={s.label}>{aiResult.provider} · {aiResult.model}{aiResult.fallbackUsed?' · FALLBACK':''}</Text><Text style={[s.muted,{color:C.text,marginTop:10,lineHeight:20}]}>{aiResult.answer}</Text><Text style={s.muted}>{aiResult.disclaimer}</Text></View>:null}
 </View>
 </>}
 {activeTab==='safety'&&<>
 <Text style={s.section}>CAPITAL PROTECTION & SAFETY</Text><View style={s.panel}>
 <View style={s.row}><Text style={s.label}>Global bot status</Text><Text style={[s.status,!global?.enabled&&{color:C.amber}]}>{global?.enabled?'ACTIVE':'PAUSED'}</Text></View>
 <View style={s.row}><Text style={s.label}>Emergency stop</Text><Text style={[s.status,global?.emergency_stop?{color:C.red}:{color:C.green}]}>{global?.emergency_stop?'ENGAGED':'NOT ENGAGED'}</Text></View>
 <View style={s.row}><Text style={s.label}>Live real-money orders</Text><Text style={[s.status,{color:C.amber}]}>LOCKED</Text></View>
 {Object.entries(controls?.risk??{}).map(([key,value])=><View style={s.row} key={key}><Text style={s.label}>{key.replace(/_/g,' ').toUpperCase()}</Text><Text style={s.status}>{String(value)}</Text></View>)}
 <Text style={s.muted}>Risk settings shown here are server-reported values. This screen does not change risk limits or authorize live trading.</Text></View>
 </>}

 </ScrollView><View style={s.tabBar}>{([{id:'home',icon:'⌂',label:'Home'},{id:'markets',icon:'◈',label:'Markets'},{id:'trade',icon:'⇄',label:'Trade'},{id:'ai',icon:'✧',label:'AI'},{id:'safety',icon:'盾',label:'Safety'}] as const).map(tab=><Pressable key={tab.id} accessibilityRole="button" accessibilityState={{selected:activeTab===tab.id}} onPress={()=>setActiveTab(tab.id)} style={[s.tabItem,activeTab===tab.id&&s.tabItemActive]}><Text style={[s.tabIcon,activeTab===tab.id&&s.tabTextActive]}>{tab.icon}</Text><Text style={[s.tabLabel,activeTab===tab.id&&s.tabTextActive]}>{tab.label}</Text></Pressable>)}</View></SafeAreaView>;
}
const s=StyleSheet.create({safe:{flex:1,backgroundColor:C.bg},page:{paddingHorizontal:12,paddingTop:48,paddingBottom:18,width:'100%',alignSelf:'center'},passwordRow:{flexDirection:'row',alignItems:'center',backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:10,marginBottom:12},passwordInput:{flex:1,color:C.text,padding:14,minHeight:50},passwordToggle:{paddingHorizontal:16,paddingVertical:14},passwordToggleText:{color:C.green,fontSize:10,fontWeight:'900',letterSpacing:.8},tabBar:{flexDirection:'row',backgroundColor:'#0D1524',borderTopWidth:1,borderTopColor:C.border,paddingTop:5,paddingBottom:5,paddingHorizontal:3,minHeight:54,position:'relative',bottom:38,marginBottom:-38},tabItem:{flex:1,minWidth:0,alignItems:'center',justifyContent:'center',paddingVertical:5,borderRadius:8,marginHorizontal:1},tabItemActive:{backgroundColor:'#17352F'},tabIcon:{fontSize:16,color:C.muted,fontWeight:'800',marginBottom:1},tabLabel:{fontSize:8,color:C.muted,fontWeight:'800',letterSpacing:0},tabTextActive:{color:C.green},safetyStrip:{flexDirection:'row',alignItems:'center',gap:6,backgroundColor:'#151F2D',borderWidth:1,borderColor:'#59414A',borderRadius:10,paddingHorizontal:9,paddingVertical:6,marginHorizontal:10,marginTop:5,marginBottom:3},safetyTitle:{color:C.green,fontSize:10,fontWeight:'900',letterSpacing:.7},authPage:{flex:1,justifyContent:'center',padding:24},head:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12},eyebrow:{color:C.muted,fontSize:9,letterSpacing:1.3,fontWeight:'700'},brand:{color:C.text,fontSize:22,fontWeight:'900',marginBottom:10,flexShrink:1},pill:{color:C.green,borderColor:C.border,borderWidth:1,borderRadius:20,padding:9,fontSize:10,fontWeight:'900'},notice:{backgroundColor:'#1A2638',borderColor:'#3C536F',borderWidth:1,borderRadius:10,padding:10,marginBottom:12},muted:{color:C.muted,fontSize:11,lineHeight:17,marginTop:4},section:{color:C.muted,fontSize:10,fontWeight:'900',letterSpacing:1,marginBottom:7,marginTop:11,flexShrink:1},grid:{flexDirection:'row',flexWrap:'wrap',gap:8,marginBottom:12},metric:{width:'46%',flexGrow:1,backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:10,padding:11,minHeight:66},value:{color:C.text,fontSize:18,fontWeight:'800',marginTop:5,flexShrink:1},price:{color:C.text,fontSize:27,fontWeight:'900',letterSpacing:.3,marginTop:4},interval:{borderWidth:1,borderRadius:7,paddingHorizontal:10,paddingVertical:8,alignItems:'center',flex:1},candleChart:{height:132,flexDirection:'row',alignItems:'flex-end',justifyContent:'space-around',paddingHorizontal:4,paddingTop:8,overflow:'hidden',borderBottomWidth:1,borderBottomColor:C.border},candleColumn:{height:120,alignItems:'center',justifyContent:'flex-end',flex:1},panel:{backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:10,paddingHorizontal:11,paddingVertical:3,marginBottom:12,width:'100%',alignSelf:'center'},control:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:10,borderBottomWidth:1,borderBottomColor:C.border,gap:6},copy:{flex:1,minWidth:0,paddingRight:6},label:{color:C.text,fontSize:11,fontWeight:'700',flexShrink:1},row:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:5,paddingVertical:9,borderBottomWidth:1,borderBottomColor:C.border},status:{color:C.green,fontSize:9,fontWeight:'900',flexShrink:1,textAlign:'right'},lock:{backgroundColor:'#291C25',borderColor:'#6B3948',borderWidth:1,borderRadius:12,padding:14,marginBottom:20},footer:{textAlign:'center',color:'#65738B',fontSize:9,letterSpacing:1,marginTop:16},input:{backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:9,color:C.text,padding:11,marginBottom:9,maxWidth:'100%'},button:{backgroundColor:'#17664F',borderRadius:8,paddingVertical:10,paddingHorizontal:11,alignItems:'center',marginVertical:4,maxWidth:'100%'},danger:{backgroundColor:'#7B2C3B'},buttonText:{color:C.text,fontWeight:'900',fontSize:9,letterSpacing:.4,flexShrink:1,textAlign:'center'},link:{color:C.green,textAlign:'center',padding:16,fontSize:12},error:{color:C.red,fontSize:11,marginBottom:12},position:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:12,borderBottomWidth:1,borderBottomColor:C.border}});
