import React,{useCallback,useEffect,useState} from 'react';
import {ActivityIndicator,Alert,Pressable,SafeAreaView,ScrollView,StatusBar,StyleSheet,Switch,Text,TextInput,View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getApp,getApps,initializeApp} from 'firebase/app';
import {createUserWithEmailAndPassword,getAuth,getReactNativePersistence,initializeAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut,type User} from 'firebase/auth';
import {StatusBar as ExpoStatusBar} from 'expo-status-bar';
const C={bg:'#080D18',panel:'#111A2B',border:'#243149',text:'#F3F6FC',muted:'#91A0B8',green:'#38D996',amber:'#F4B860',red:'#FF667A'};
const cfg={apiKey:process.env.EXPO_PUBLIC_FIREBASE_API_KEY,authDomain:process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,projectId:process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,appId:process.env.EXPO_PUBLIC_FIREBASE_APP_ID};
const firebaseConfigured=Boolean(cfg.apiKey&&cfg.authDomain&&cfg.projectId&&cfg.appId);
const firebaseOptions={apiKey:cfg.apiKey??'',authDomain:cfg.authDomain??'',projectId:cfg.projectId??'',appId:cfg.appId??''};
const app=firebaseConfigured?(getApps().length?getApp():initializeApp(firebaseOptions)):null;
const auth=app?(()=>{try{return initializeAuth(app,{persistence:getReactNativePersistence(AsyncStorage)})}catch{return getAuth(app)}})():null;
const API=(process.env.EXPO_PUBLIC_API_BASE_URL??'https://jp-sigma-fx-api.incdisplay.workers.dev').replace(/\/+$/,'');
type Controls={global?:{enabled:boolean;emergency_stop:boolean;reason?:string};strategies:Array<{strategy_id:string;enabled:boolean;implemented:boolean}>;account?:{mode:string;demo_balance:string;demo_equity:string;daily_realized_pnl:string};risk?:Record<string,string|number>};
type LiveStatus={activeMode:string;demoAvailable:boolean;liveAvailable:boolean;liveOrderExecutionEnabled:boolean;ownerAllowed:boolean;environment:string;exchanges:Array<{venue:string;credentialsConfigured:boolean;connected:boolean;lastVerifiedAt:string|null;lastErrorCode:string|null}>;note:string};
type Position={id:string;symbol:string;side:string;quantity:string;entry_price:string;stop_price:string};
type ProviderStatus={provider:string;label:string;status:string;configured:boolean;capabilities:string[];note?:string};
type IntelligenceSource={provider:string;category:string;status:string;reason?:string;data?:unknown};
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
function Button({title,onPress,danger=false,disabled=false}:{title:string;onPress:()=>void;danger?:boolean;disabled?:boolean}){return <Pressable disabled={disabled} onPress={onPress} style={[s.button,danger&&s.danger,disabled&&{opacity:.45}]}><Text style={s.buttonText}>{title}</Text></Pressable>}
function Metric({label,value}:{label:string;value:string}){return <View style={s.metric}><Text style={s.muted}>{label}</Text><Text style={s.value}>{value}</Text></View>}
export default function App(){
 const[user,setUser]=useState<User|null>(null),[authReady,setAuthReady]=useState(false);
 const[email,setEmail]=useState(''),[password,setPassword]=useState(''),[register,setRegister]=useState(false);
 const[busy,setBusy]=useState(false),[error,setError]=useState('');
 const[controls,setControls]=useState<Controls|null>(null),[positions,setPositions]=useState<Position[]>([]);
 const[liveStatus,setLiveStatus]=useState<LiveStatus|null>(null);
 const[market,setMarket]=useState<{provider:string;connected:boolean;feeds?:Array<{venue:string;symbol:string;status:string;ageMs:number|null}>;ticks:unknown[]}|null>(null);
 const[aiStatus,setAiStatus]=useState<{enabled:boolean;configured:Array<{provider:string;model:string}>;remaining:number;dailyLimit:number}|null>(null);
 const[dataProviders,setDataProviders]=useState<ProviderStatus[]>([]);
 const[intelSymbol,setIntelSymbol]=useState('BTCUSDT');
 const[intelligence,setIntelligence]=useState<IntelligenceOverview|null>(null);
 const[aiQuestion,setAiQuestion]=useState('Review the current short-term market structure and identify what would invalidate the bias.');
 const[aiResult,setAiResult]=useState<{provider:string;model:string;answer:string;fallbackUsed:boolean;disclaimer:string}|null>(null);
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
  const [c,p,m,a,d,l]=await Promise.all([api('/v1/controls'),api('/v1/demo/positions'),api('/v1/market/snapshot'),api('/v1/ai/status'),api('/v1/data/status'),api('/v1/live/status')]);
  setControls(c);setPositions(p.positions??[]);setMarket(m);setAiStatus(a);setDataProviders(d.providers??[]);setLiveStatus(l);
 },[api,user]);
 useEffect(()=>{if(!auth){setAuthReady(true);return}return onAuthStateChanged(auth,u=>{setUser(u);setAuthReady(true)})},[]);
 useEffect(()=>{if(user){setBusy(true);refresh().catch(e=>setError(e.message)).finally(()=>setBusy(false))}else{setControls(null);setPositions([]);setDataProviders([])}},[user,refresh]);
 async function authenticate(){if(!auth)return;setBusy(true);setError('');try{if(register)await createUserWithEmailAndPassword(auth,email.trim(),password);else await signInWithEmailAndPassword(auth,email.trim(),password)}catch(e){setError(e instanceof Error?e.message:'Authentication failed')}finally{setBusy(false)}}
 async function action(fn:()=>Promise<unknown>){setBusy(true);setError('');try{await fn();await refresh()}catch(e){setError(e instanceof Error?e.message:'Request failed')}finally{setBusy(false)}}
 if(!authReady)return <SafeAreaView style={s.safe}><ActivityIndicator color={C.green}/></SafeAreaView>;
 if(!firebaseConfigured||!auth)return <SafeAreaView style={s.safe}><View style={s.authPage}><Text style={s.brand}>JP SIGMA <Text style={{color:C.green}}>FX</Text></Text><Text style={s.section}>FIREBASE CONFIGURATION REQUIRED</Text><Text style={s.muted}>Set the Expo public Firebase values and API URL in the mobile environment before signing in. The app intentionally does not expose an unauthenticated dashboard.</Text></View></SafeAreaView>;
 if(!user)return <SafeAreaView style={s.safe}><StatusBar barStyle="light-content"/><ExpoStatusBar style="light"/><View style={s.authPage}><Text style={s.eyebrow}>AUTONOMOUS SCALPING PLATFORM</Text><Text style={s.brand}>JP SIGMA <Text style={{color:C.green}}>FX</Text></Text><Text style={s.section}>{register?'CREATE ACCOUNT':'SIGN IN'}</Text><TextInput value={email} onChangeText={setEmail} placeholder="Email address" placeholderTextColor={C.muted} autoCapitalize="none" keyboardType="email-address" style={s.input}/><TextInput value={password} onChangeText={setPassword} placeholder="Password" placeholderTextColor={C.muted} secureTextEntry style={s.input}/>{error?<Text style={s.error}>{error}</Text>:null}<Button title={busy?'PLEASE WAIT':register?'CREATE ACCOUNT':'SIGN IN'} onPress={()=>void authenticate()} disabled={busy||!email||password.length<6}/><Pressable onPress={()=>{setRegister(!register);setError('')}}><Text style={s.link}>{register?'Already registered? Sign in':'New here? Create an account'}</Text></Pressable></View></SafeAreaView>;
 const global=controls?.global,enabledStrategies=controls?.strategies?.filter(x=>x.enabled&&x.implemented).length??0;
 return <SafeAreaView style={s.safe}><StatusBar barStyle="light-content"/><ExpoStatusBar style="light"/><ScrollView contentContainerStyle={s.page}>
 <View style={s.head}><View><Text style={s.eyebrow}>AUTONOMOUS SCALPING PLATFORM</Text><Text style={s.brand}>JP SIGMA <Text style={{color:C.green}}>FX</Text></Text></View><Text style={s.pill}>DEMO MODE</Text></View>
 <View style={s.notice}><Text style={{color:C.amber,fontWeight:'900',fontSize:11}}>DEMO ENVIRONMENT</Text><Text style={s.muted}>Authenticated backend controls are active. Demo orders use simulated fills and do not reach an exchange.</Text></View>
 {error?<Text style={s.error}>{error}</Text>:null}
 <Text style={s.section}>DEMO ACCOUNT</Text><View style={s.grid}><Metric label="Account equity" value={controls?.account?.demo_equity?Number(controls.account.demo_equity).toFixed(2):'—'}/><Metric label="Today's net P&L" value={controls?.account?.daily_realized_pnl?Number(controls.account.daily_realized_pnl).toFixed(2):'0.00'}/><Metric label="Open positions" value={String(positions.length)}/><Metric label="Active strategies" value={String(enabledStrategies)}/></View>
 <Text style={s.section}>ACCOUNT MODE · DEMO & LIVE</Text><View style={s.panel}>
 <View style={s.row}><Text style={s.label}>DEMO</Text><Text style={s.status}>ACTIVE · SIMULATED ORDERS</Text></View>
 <View style={s.row}><Text style={s.label}>LIVE</Text><Text style={[s.status,{color:C.amber}]}>TESTNET SETUP · REAL ORDERS LOCKED</Text></View>
 <Text style={s.muted}>Demo remains available at all times. Live setup verifies an exchange account on testnet first. This release does not send real-money orders.</Text>
 <View style={{marginTop:8}}>
 {(liveStatus?.exchanges??[]).map(exchange=><View key={exchange.venue} style={{paddingVertical:10,borderTopWidth:1,borderTopColor:C.border}}>
  <View style={s.row}><Text style={s.label}>{exchange.venue} FUTURES</Text><Text style={[s.status,!exchange.connected&&{color:C.amber}]}>{exchange.connected?'TESTNET VERIFIED':exchange.credentialsConfigured?'NOT CONNECTED':'CREDENTIALS MISSING'}</Text></View>
  <Button title={busy?'PLEASE WAIT':exchange.connected?'DISCONNECT':'CONNECT TESTNET'} onPress={()=>void action(()=>api(exchange.connected?'/v1/live/disconnect':'/v1/live/connect','POST',{venue:exchange.venue}))} disabled={busy||!liveStatus?.ownerAllowed||(!exchange.credentialsConfigured&&!exchange.connected)} danger={exchange.connected}/>
  {exchange.lastErrorCode?<Text style={s.muted}>Last connection issue: {exchange.lastErrorCode}</Text>:null}
 </View>)}
 </View>
 <Text style={s.muted}>{liveStatus?.note??'Live exchange connection is not yet configured.'}</Text>
 </View>
 <Text style={s.section}>PERSISTENT OPERATIONS CONTROL</Text><View style={s.panel}>
 <View style={s.control}><View style={s.copy}><Text style={s.label}>Activate all implemented agents</Text><Text style={s.muted}>Server-persisted global control</Text></View><Switch value={Boolean(global?.enabled)} disabled={busy||Boolean(global?.emergency_stop)} onValueChange={v=>void action(()=>api('/v1/controls/global','PUT',{enabled:v,reason:'mobile_global_switch'}))} trackColor={{true:'#197A5B'}}/></View>
 <View style={s.control}><View style={s.copy}><Text style={s.label}>Emergency stop</Text><Text style={s.muted}>Disables new entries and all strategy agents</Text></View><Switch value={Boolean(global?.emergency_stop)} disabled={busy||Boolean(global?.emergency_stop)} onValueChange={v=>{if(v)Alert.alert('Activate emergency stop?','This will immediately block new entries.',[{text:'Cancel',style:'cancel'},{text:'Activate',style:'destructive',onPress:()=>void action(()=>api('/v1/controls/emergency-stop','POST',{reason:'mobile_emergency_stop'}))}])}} trackColor={{true:'#8E3040'}}/></View>
 </View>
 <Text style={s.section}>STRATEGY AGENTS</Text><View style={s.panel}>{controls?.strategies?.map(st=><View key={st.strategy_id} style={s.control}><View style={s.copy}><Text style={s.label}>{st.strategy_id.toUpperCase().replace('-',' ')}</Text><Text style={s.muted}>{st.implemented?'Available':'Not yet implemented'}</Text></View><Switch value={st.enabled} disabled={!st.implemented||busy||Boolean(global?.emergency_stop)} onValueChange={v=>void action(()=>api('/v1/controls/strategies/'+st.strategy_id,'PUT',{enabled:v}))} trackColor={{true:'#197A5B'}}/></View>)}</View>
 <Text style={s.section}>OPEN DEMO POSITIONS</Text><View style={s.panel}>{positions.length===0?<Text style={s.muted}>No open Demo positions.</Text>:positions.map(p=><View key={p.id} style={s.position}><View><Text style={s.label}>{p.symbol} · {p.side}</Text><Text style={s.muted}>Qty {p.quantity} · Entry {p.entry_price} · Stop {p.stop_price}</Text></View><Button title="CLOSE" danger onPress={()=>void action(()=>api('/v1/demo/positions/'+p.id+'/close','POST',{}))} disabled={busy}/></View>)}</View>
 <Text style={s.section}>MARKET DATA & SERVICES</Text><View style={s.panel}><View style={s.row}><Text style={s.label}>Market provider</Text><Text style={s.status}>{market?.connected?'CONNECTED':market?.provider==='not_configured'?'NOT CONFIGURED':'STALE / OFFLINE'}</Text></View>{market?.feeds?.map(f=><View style={s.row} key={f.venue+'-'+f.symbol}><Text style={s.label}>{f.venue} · {f.symbol} PERPETUAL</Text><Text style={[s.status,f.status!=='FRESH'&&{color:C.red}]}>{f.status}</Text></View>)}<View style={s.row}><Text style={s.label}>Latest market snapshots</Text><Text style={s.status}>{String(market?.ticks?.length??0)}</Text></View><View style={s.row}><Text style={s.label}>API connection</Text><Text style={s.status}>AUTHENTICATED</Text></View></View>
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
 <Button title={busy?'PLEASE WAIT':aiStatus?.enabled?'ANALYZE BTCUSDT · BINANCE':'LLM NOT ENABLED'} onPress={()=>void action(async()=>{const result=await api('/v1/ai/analyze','POST',{task:'MARKET_REVIEW',venue:'BINANCE',symbol:'BTCUSDT',question:aiQuestion});setAiResult(result)})} disabled={busy||!aiStatus?.enabled||!aiStatus?.configured?.length||!market?.feeds?.some(f=>f.venue==='BINANCE'&&f.symbol==='BTCUSDT'&&f.status==='FRESH')}/>
 {aiResult?<View style={{borderTopWidth:1,borderTopColor:C.border,paddingTop:12,marginTop:8}}><Text style={s.label}>{aiResult.provider} · {aiResult.model}{aiResult.fallbackUsed?' · FALLBACK':''}</Text><Text style={[s.muted,{color:C.text,marginTop:10,lineHeight:20}]}>{aiResult.answer}</Text><Text style={s.muted}>{aiResult.disclaimer}</Text></View>:null}
 </View>
 <View style={s.lock}><Text style={{color:C.red,fontWeight:'900',marginBottom:5}}>REAL-MONEY EXECUTION NOT RELEASED</Text><Text style={s.muted}>The app now supports Demo mode and testnet exchange account verification. Real orders remain blocked until the order adapters, protective orders, reconciliation, risk tests and separate live authorization are complete.</Text></View>
 <Button title={busy?'REFRESHING…':'REFRESH DASHBOARD'} onPress={()=>void action(async()=>{})} disabled={busy}/><Pressable onPress={()=>void signOut(auth)}><Text style={s.link}>Sign out · {user.email??user.uid}</Text></Pressable>
 <Text style={s.footer}>JP SIGMA FX • v0.2.0 • DEMO-FIRST</Text></ScrollView></SafeAreaView>;
}
const s=StyleSheet.create({safe:{flex:1,backgroundColor:C.bg},page:{padding:20,paddingBottom:40},authPage:{flex:1,justifyContent:'center',padding:24},head:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:24},eyebrow:{color:C.muted,fontSize:9,letterSpacing:1.3,fontWeight:'700'},brand:{color:C.text,fontSize:25,fontWeight:'900',marginBottom:16},pill:{color:C.green,borderColor:C.border,borderWidth:1,borderRadius:20,padding:9,fontSize:10,fontWeight:'900'},notice:{backgroundColor:'#1A2638',borderColor:'#3C536F',borderWidth:1,borderRadius:12,padding:14,marginBottom:22},muted:{color:C.muted,fontSize:11,lineHeight:17,marginTop:4},section:{color:C.muted,fontSize:10,fontWeight:'900',letterSpacing:1.4,marginBottom:10,marginTop:16},grid:{flexDirection:'row',flexWrap:'wrap',gap:10,marginBottom:18},metric:{width:'48%',backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:12,padding:14,minHeight:76},value:{color:C.text,fontSize:20,fontWeight:'800',marginTop:8},panel:{backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:12,paddingHorizontal:14,paddingVertical:4,marginBottom:18},control:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:14,borderBottomWidth:1,borderBottomColor:C.border},copy:{flex:1,paddingRight:12},label:{color:C.text,fontSize:12,fontWeight:'700'},row:{flexDirection:'row',justifyContent:'space-between',paddingVertical:13,borderBottomWidth:1,borderBottomColor:C.border},status:{color:C.green,fontSize:10,fontWeight:'900'},lock:{backgroundColor:'#291C25',borderColor:'#6B3948',borderWidth:1,borderRadius:12,padding:14,marginBottom:20},footer:{textAlign:'center',color:'#65738B',fontSize:9,letterSpacing:1,marginTop:16},input:{backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:10,color:C.text,padding:14,marginBottom:12},button:{backgroundColor:'#17664F',borderRadius:9,paddingVertical:12,paddingHorizontal:16,alignItems:'center',marginVertical:6},danger:{backgroundColor:'#7B2C3B'},buttonText:{color:C.text,fontWeight:'900',fontSize:10,letterSpacing:.7},link:{color:C.green,textAlign:'center',padding:16,fontSize:12},error:{color:C.red,fontSize:11,marginBottom:12},position:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:12,borderBottomWidth:1,borderBottomColor:C.border}});
