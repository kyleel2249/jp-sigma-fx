import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ActivityIndicator,Alert,Animated,Easing,ScrollView,StatusBar,Text,View} from 'react-native';
import {SafeAreaProvider,SafeAreaView,useSafeAreaInsets} from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getApp,getApps,initializeApp} from 'firebase/app';
import {getAuth,getReactNativePersistence,initializeAuth,onAuthStateChanged,signOut,type User} from 'firebase/auth';
import {StatusBar as ExpoStatusBar} from 'expo-status-bar';
import {NoticeTitle,SectionTitle} from './src/components';
import {C} from './src/theme';
import {FadeIn,PressableScale} from './src/ui';
import {s} from './src/styles';
import {Button} from './src/components';
import {request} from './src/apiClient';
import {AuthScreen} from './src/AuthScreen';
import {VerifyBanner} from './src/VerifyBanner';
import {UpdateBanner} from './src/UpdateCheck';
import {ageLabel,snapshotCacheKey} from './src/cache';
import {clearCache,readCache,writeCache} from './src/storage';
import {ApiError} from './src/apiClient';
import {HomeScreen} from './src/screens/HomeScreen';
import {TradeScreen} from './src/screens/TradeScreen';
import {MarketsScreen} from './src/screens/MarketsScreen';
import {AiScreen} from './src/screens/AiScreen';
import {SafetyScreen} from './src/screens/SafetyScreen';
import type {Venue,IntervalId} from './src/chartMath';
import type {AgentCycle,AiResult,AiStatus,AppCtx,Controls,IntelligenceOverview,LiveStatus,MarketInstrument,MarketSnapshot,Position,ProviderStatus,Tab,WatchPair} from './src/types';
const cfg={apiKey:process.env.EXPO_PUBLIC_FIREBASE_API_KEY,authDomain:process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,projectId:process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,appId:process.env.EXPO_PUBLIC_FIREBASE_APP_ID};
const firebaseConfigured=Boolean(cfg.apiKey&&cfg.authDomain&&cfg.projectId);
const firebaseOptions={apiKey:cfg.apiKey??'',authDomain:cfg.authDomain??'',projectId:cfg.projectId??'',...(cfg.appId?{appId:cfg.appId}:{})};
const app=firebaseConfigured?(getApps().length?getApp():initializeApp(firebaseOptions)):null;
const auth=app?(()=>{try{return initializeAuth(app,{persistence:getReactNativePersistence(AsyncStorage)})}catch{return getAuth(app)}})():null;
const API=(process.env.EXPO_PUBLIC_API_BASE_URL??'https://jp-sigma-fx-api.incdisplay.workers.dev').replace(/\/+$/,'');
const EDGES=['top','left','right'] as const;

export default function App(){return <SafeAreaProvider><Root/></SafeAreaProvider>}

function Root(){
 const insets=useSafeAreaInsets();
 const freshData=useRef(false);
 const[user,setUser]=useState<User|null>(null),[authReady,setAuthReady]=useState(false),[,setVerifyTick]=useState(0),[snapshotAt,setSnapshotAt]=useState<number|null>(null),[lastSync,setLastSync]=useState<number|null>(null);
 const pulse=useRef(new Animated.Value(0.35)).current;
 useEffect(()=>{const animation=Animated.loop(Animated.sequence([Animated.timing(pulse,{toValue:1,duration:1100,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),Animated.timing(pulse,{toValue:0.35,duration:1100,easing:Easing.inOut(Easing.ease),useNativeDriver:true})]));animation.start();return()=>animation.stop()},[pulse]);
 const[activeTab,setActiveTab]=useState<Tab>('home');
 const[busy,setBusy]=useState(false),[error,setError]=useState('');
 const[controls,setControls]=useState<Controls|null>(null),[positions,setPositions]=useState<Position[]>([]);
 const[liveStatus,setLiveStatus]=useState<LiveStatus|null>(null);
 const[market,setMarket]=useState<MarketSnapshot|null>(null);
 const[marketInstruments,setMarketInstruments]=useState<MarketInstrument[]>([]),[watchlist,setWatchlist]=useState<MarketInstrument[]>([]);
 const[marketVenue,setMarketVenue]=useState<"BITGET">("BITGET"),[marketSearch,setMarketSearch]=useState(""),[marketSelected,setMarketSelected]=useState<MarketInstrument|null>(null);
 const[chartVenue,setChartVenue]=useState<Venue>("BITGET"),[chartSymbol,setChartSymbol]=useState("BTCUSDT"),[chartInterval,setChartInterval]=useState<IntervalId>("1m");
 const scrollRef=useRef<ScrollView>(null);
 const[aiStatus,setAiStatus]=useState<AiStatus|null>(null);
 const[dataProviders,setDataProviders]=useState<ProviderStatus[]>([]);
 const[intelSymbol,setIntelSymbol]=useState('BTCUSDT');
 const[intelligence,setIntelligence]=useState<IntelligenceOverview|null>(null);
 const[aiQuestion,setAiQuestion]=useState('Review the current short-term market structure and identify what would invalidate the bias.');
 const[aiResult,setAiResult]=useState<AiResult|null>(null);
 const[agentCycle,setAgentCycle]=useState<AgentCycle|null>(null);
 const api=useCallback(async(path:string,method='GET',body?:unknown)=>{
  if(!user)throw new Error('Sign in required');
  if(!API)throw new Error('EXPO_PUBLIC_API_BASE_URL is not configured');
  const token=await user.getIdToken();
  return request(API,path,token,method,body);
 },[user]);
 const refresh=useCallback(async()=>{
  if(!user)return;
  const settled=await Promise.allSettled([api('/v1/controls'),api('/v1/demo/positions'),api('/v1/market/snapshot'),api('/v1/ai/status'),api('/v1/data/status'),api('/v1/live/status'),api('/v1/market/instruments?venue=BITGET&limit=500&status=TRADABLE'),api('/v1/market/watchlist')]);
  const got=(i:number):any=>{const r=settled[i];return r&&r.status==='fulfilled'?r.value:null};
  const [c,p,m,a,d,l,bitgetCatalog,w]=[0,1,2,3,4,5,6,7].map(got);
  const failed=settled.find((r):r is PromiseRejectedResult=>r.status==='rejected');
  if(failed)setError(failed.reason instanceof Error?failed.reason.message:'Some dashboard data failed to load');
  const allDown=settled.every(r=>r.status==='rejected');
  if(allDown&&failed&&failed.reason instanceof ApiError&&failed.reason.status===null){/* offline: keep showing the saved snapshot */}
  else if(c||p){
    freshData.current=true;setLastSync(Date.now());setSnapshotAt(null);
    void writeCache(snapshotCacheKey(user.uid),{controls:c,positions:p?.positions??null,liveStatus:l,market:m,aiStatus:a,watchlist:w?.watchlist??null});
  }
  if(c)setControls(c);if(p)setPositions(p.positions??[]);if(m)setMarket(m);if(a)setAiStatus(a);if(d)setDataProviders(d.providers??[]);if(l)setLiveStatus(l);
  if(bitgetCatalog)setMarketInstruments(bitgetCatalog.instruments??[]);if(w)setWatchlist(w.watchlist??[]);
 },[api,user]);
 useEffect(()=>{if(!auth){setAuthReady(true);return}return onAuthStateChanged(auth,u=>{setUser(u);setAuthReady(true)})},[]);
 useEffect(()=>{
  if(!user)return;
  let live=true;
  void readCache(snapshotCacheKey(user.uid),(d):d is Record<string,any>=>!!d&&typeof d==='object').then(entry=>{
   if(!entry||!live||freshData.current)return;
   const d=entry.data;
   setControls(prev=>prev??d.controls??null);setPositions(prev=>prev.length?prev:(d.positions??[]));setLiveStatus(prev=>prev??d.liveStatus??null);setMarket(prev=>prev??d.market??null);setAiStatus(prev=>prev??d.aiStatus??null);setWatchlist(prev=>prev.length?prev:(d.watchlist??[]));
   setSnapshotAt(prev=>prev===null?entry.savedAt:prev);
  });
  return()=>{live=false};
 },[user]);
 useEffect(()=>{if(user){setBusy(true);refresh().catch(e=>setError(e.message)).finally(()=>setBusy(false))}else{setControls(null);setPositions([]);setDataProviders([]);setMarketInstruments([]);setWatchlist([]);setMarketSelected(null)}},[user,refresh]);
  useEffect(()=>{if(!user||(activeTab!=='home'&&activeTab!=='markets'))return;const timer=setInterval(()=>{void api('/v1/market/snapshot').then(setMarket).catch(()=>undefined)},15_000);return()=>clearInterval(timer)},[user,api,activeTab]);
 async function action(fn:()=>Promise<unknown>){setBusy(true);setError('');try{await fn();await refresh()}catch(e){setError(e instanceof Error?e.message:'Request failed')}finally{setBusy(false)}}
 if(!authReady)return <SafeAreaView style={s.safe} edges={EDGES}><ActivityIndicator color={C.green}/></SafeAreaView>;
 if(!firebaseConfigured||!auth)return <SafeAreaView style={s.safe} edges={EDGES}><View style={s.authPage}><Text style={s.brand}>JP SIGMA <Text style={{color:C.accent}}>FX</Text></Text><SectionTitle>FIREBASE CONFIGURATION REQUIRED</SectionTitle><Text style={s.muted}>Set the Expo public Firebase values and API URL in the mobile environment before signing in. The app intentionally does not expose an unauthenticated dashboard.</Text></View></SafeAreaView>;
 if(!user)return <SafeAreaView style={s.safe} edges={EDGES}><StatusBar barStyle="light-content"/><ExpoStatusBar style="light"/><AuthScreen auth={auth}/></SafeAreaView>;
 const global=controls?.global,enabledStrategies=controls?.strategies?.filter(x=>x.enabled&&x.implemented).length??0;
 const visibleMarkets=marketInstruments.filter(item=>item.venue===marketVenue&&(marketSearch.trim()===""||item.symbol.includes(marketSearch.trim().toUpperCase())||item.baseAsset.includes(marketSearch.trim().toUpperCase()))).slice(0,40);
 const homeWatchPairs=[...watchlist,...(['BTCUSDT','SOPHUSDT','XAUTUSDT'].filter(symbol=>!watchlist.some(item=>item.symbol===symbol)).map(symbol=>({venue:'BITGET' as const,symbol})))].slice(0,3);
 const chartPairs:WatchPair[]=homeWatchPairs.map(p=>({venue:p.venue as Venue,symbol:p.symbol}));
 if(!chartPairs.some(p=>p.venue===chartVenue&&p.symbol===chartSymbol))chartPairs.unshift({venue:chartVenue,symbol:chartSymbol});
 const ctx:AppCtx={user,busy,error,pulse,setActiveTab,signOut:()=>{void clearCache().finally(()=>{if(auth)void signOut(auth)})},api,action,controls,positions,liveStatus,market,marketInstruments,watchlist,marketVenue,setMarketVenue,marketSearch,setMarketSearch,marketSelected,setMarketSelected,chartVenue,setChartVenue,chartSymbol,setChartSymbol,chartInterval,setChartInterval,scrollRef,aiStatus,dataProviders,intelSymbol,setIntelSymbol,intelligence,setIntelligence,aiQuestion,setAiQuestion,aiResult,setAiResult,agentCycle,setAgentCycle,global,enabledStrategies,visibleMarkets,homeWatchPairs,chartPairs};
 return <SafeAreaView style={s.safe} edges={EDGES}><StatusBar barStyle="light-content"/><ExpoStatusBar style="light"/>{activeTab!=='home'?<View style={s.safetyStrip}><View style={{flex:1}}><Text style={[s.safetyTitle,global?.emergency_stop&&{color:C.red}]}>{global?.emergency_stop?'Emergency stop active':'Protection control'}</Text><Text style={s.muted}>{global?.emergency_stop?'New entries are blocked by the server.':'Emergency stop remains accessible on every tab.'}</Text></View><Button title={global?.emergency_stop?'STOP ACTIVE':'STOP BOT'} danger onPress={()=>{if(!global?.emergency_stop)Alert.alert('Activate emergency stop?','This immediately blocks new entries and disables strategy agents.',[{text:'Cancel',style:'cancel'},{text:'Activate',style:'destructive',onPress:()=>void action(()=>api('/v1/controls/emergency-stop','POST',{reason:'mobile_persistent_emergency_stop'}))}])}} disabled={busy||Boolean(global?.emergency_stop)}/></View>:null}<ScrollView ref={scrollRef} contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
 {activeTab!=='home'?<><Text style={s.title}>JP SIGMA FX</Text>
 <Text style={s.subtitle}>Mode: DEMO • Feed: {market?.provider??'—'} • {market?.connected===false?'STALE DATA':lastSync?'Updated '+new Date(lastSync).toLocaleTimeString():'Connecting…'}</Text></>:null}
 {error?<Text style={s.error}>{error}</Text>:null}
 {!user.emailVerified?<VerifyBanner user={user} onChanged={()=>setVerifyTick(n=>n+1)}/>:null}
 <UpdateBanner/>
 {snapshotAt!==null?<View style={s.notice} accessibilityRole="alert"><NoticeTitle color={C.amber}>OFFLINE · SHOWING SAVED DATA</NoticeTitle><Text style={s.muted}>Last synced {ageLabel(Date.now()-snapshotAt)}. Values may be out of date and actions need a connection.</Text><View style={{marginTop:6}}><Button title="RETRY" onPress={()=>{setBusy(true);refresh().catch(e=>setError(e.message)).finally(()=>setBusy(false))}}/></View></View>:null}
 
  <FadeIn key={activeTab}>
 {activeTab==='home'&&<HomeScreen ctx={ctx}/>}
 {activeTab==='trade'&&<TradeScreen ctx={ctx}/>}
 {activeTab==='markets'&&<MarketsScreen ctx={ctx}/>}
 {activeTab==='ai'&&<AiScreen ctx={ctx}/>}
 {activeTab==='safety'&&<SafetyScreen ctx={ctx}/>}
 {activeTab==='tradfi'&&<View style={s.card}><Text style={s.sectionTitle}>TradFi Markets</Text><Text style={s.muted}>Stocks, ETFs and metals are part of the new JP SIGMA FX dashboard. Verified broker or market-data connections for these instruments will be added in the next page-design phase. No stale or simulated prices are presented as live quotes.</Text><Button title="Open markets" onPress={()=>setActiveTab('markets')}/></View>}
 {activeTab==='assets'&&<View style={s.card}><Text style={s.sectionTitle}>Assets</Text><Text style={s.muted}>Portfolio details, deposits, withdrawals and account history will be designed in the next page-design phase.</Text><Button title="Open safety controls" neutral onPress={()=>setActiveTab('safety')}/></View>}
 </FadeIn></ScrollView><View style={[s.tabBar,{paddingBottom:Math.max(insets.bottom,5)}]}>{([{id:'home',icon:'⌂',label:'Home'},{id:'markets',icon:'▰',label:'Markets'},{id:'trade',icon:'⇄',label:'Trade'},{id:'tradfi',icon:'▥',label:'TradFi'},{id:'assets',icon:'▣',label:'Assets'}] as const).map(tab=><PressableScale key={tab.id} scaleTo={0.92} accessibilityRole="button" accessibilityState={{selected:activeTab===tab.id}} onPress={()=>{setActiveTab(tab.id);setError('')}} style={[s.tabItem,activeTab===tab.id&&s.tabItemActive]}><Text style={[s.tabIcon,activeTab===tab.id&&s.tabTextActive]}>{tab.icon}</Text><Text style={[s.tabLabel,activeTab===tab.id&&s.tabTextActive]}>{tab.label}</Text></PressableScale>)}</View></SafeAreaView>;
}
