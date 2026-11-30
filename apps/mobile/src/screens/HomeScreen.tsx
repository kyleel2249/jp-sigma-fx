import React,{useMemo,useState} from 'react';
import {Alert,Text,TextInput,View} from 'react-native';
import {C} from '../theme';
import {s} from '../styles';
import {PressableScale} from '../ui';
import {SCALE} from '../format';
import {formatPrice} from '../chartMath';
import type {AppCtx,WatchPair} from '../types';

const categories=['Favorites','Spot','Futures','Stocks','Commodities'] as const;
type Category=typeof categories[number];
const featured=[
 {symbol:'BTCUSDT',name:'BTC',kind:'Crypto',icon:'₿'},
 {symbol:'NVDA',name:'NVIDIA',kind:'Stock',icon:'N'},
 {symbol:'SOXL',name:'SOXL',kind:'ETF',icon:'S'},
 {symbol:'XAUTUSDT',name:'GOLD',kind:'Metal',icon:'Au'},
];
const shortcuts=[
 {name:'Super Earn',sub:'Festival',icon:'↗'},
 {name:'Rewards',sub:'',icon:'▣'},
 {name:'Referral',sub:'',icon:'♙+'},
 {name:'PoolX',sub:'',icon:'⚒'},
 {name:'More',sub:'',icon:'⊞'},
];

function priceFor(ctx:AppCtx,symbol:string){
 const tick=ctx.market?.ticks?.find(t=>t.symbol===symbol);
 return tick?formatPrice(Number(tick.price_i)/SCALE):null;
}
function pairName(symbol:string){return symbol.replace(/USDT$/,'')+'/USDT';}

export function HomeScreen({ctx}:{ctx:AppCtx}){
 const{controls,global,homeWatchPairs,market,setActiveTab,setChartSymbol,setChartVenue,signOut,user}=ctx;
 const[hidden,setHidden]=useState(false);
 const[query,setQuery]=useState('');
 const[category,setCategory]=useState<Category>('Favorites');
 const[sortPrice,setSortPrice]=useState<'asc'|'desc'>('desc');
 const equity=Number(controls?.account?.demo_equity_i??0)/SCALE;
 const available=Number(controls?.account?.demo_balance_i??0)/SCALE;
 const isLive=controls?.account?.mode==='LIVE';
 const marketReady=Boolean(market?.connected);
 const getPair=(symbol:string)=>homeWatchPairs.find(p=>p.symbol===symbol);
 const featuredData=featured.map(item=>{
  const pair=getPair(item.symbol);
  const tick=pair?market?.ticks?.find(t=>t.symbol===item.symbol):undefined;
  const isAvailable=Boolean(tick);
  return {...item,price:tick?formatPrice(Number(tick.price_i)/SCALE):null,change:null,isAvailable};
 });
 const listing=useMemo(()=>{
  let rows:WatchPair[]=[];
  if(category==='Favorites')rows=homeWatchPairs;
  else if(category==='Futures')rows=marketWatchPairs(homeWatchPairs,market?.ticks??[]);
  else if(category==='Spot')rows=[];
  const q=query.trim().toUpperCase();
  rows=rows.filter(p=>!q||p.symbol.includes(q)||p.symbol.replace('USDT','').includes(q));
  return [...rows].sort((a,b)=>{
   const av=market?.ticks?.find(t=>t.symbol===a.symbol)?.price_i??0;
   const bv=market?.ticks?.find(t=>t.symbol===b.symbol)?.price_i??0;
   return (sortPrice==='desc'?-1:1)*(av-bv);
  });
 },[category,homeWatchPairs,market,query,sortPrice]);
 const openPair=(pair:WatchPair)=>{
  setChartVenue(pair.venue);setChartSymbol(pair.symbol);setActiveTab('markets');
 };
 const openMore=()=>Alert.alert('More services','Additional services are being organised for the JP SIGMA FX home experience.',[
  {text:'AI Insights',onPress:()=>setActiveTab('ai')},
  {text:'Safety & Protection',onPress:()=>setActiveTab('safety')},
  {text:'Close',style:'cancel'},
 ]);
 const showService=(name:string)=>{
  if(name==='More'){openMore();return}
  Alert.alert(name,name==='Referral'?'Referral programme will be connected in a later feature release.':'This service will be implemented in a later JP SIGMA FX feature release.');
 };
 const accountLabel=hidden?'••••••••':equity>0?equity.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 const balanceLabel=hidden?'••••':available>0?available.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 return <>
  <View style={home.topBar}>
   <PressableScale onPress={()=>Alert.alert('JP SIGMA FX',user.email??'Account', [{text:'Sign out',style:'destructive',onPress:signOut},{text:'Close',style:'cancel'}])} style={home.profile}><Text style={home.profileGlyph}>◆</Text></PressableScale>
   <View style={home.searchBox}><Text style={home.searchIcon}>⌕</Text><TextInput value={query} onChangeText={setQuery} placeholder="Search markets" placeholderTextColor={C.muted} autoCapitalize="characters" returnKeyType="search" style={home.searchInput} onSubmitEditing={()=>setActiveTab('markets')}/></View>
   <PressableScale onPress={()=>setActiveTab('tradfi')} style={home.stockButton}><Text style={home.stockGlyph}>▥</Text><Text style={home.stockText}>Stock+</Text></PressableScale>
   <PressableScale onPress={()=>Alert.alert('Notifications','You are all caught up.')} style={home.bell}><Text style={home.bellGlyph}>♟</Text></PressableScale>
  </View>
  {global?.emergency_stop?<PressableScale onPress={()=>setActiveTab('safety')} style={home.stopNotice}><Text style={home.stopTitle}>EMERGENCY STOP ACTIVE</Text><Text style={home.stopText}>New entries are blocked. Open Safety for protection controls.</Text></PressableScale>:null}

  <View style={home.balanceBlock}>
   <View style={home.balanceLabelRow}><Text style={home.mutedTitle}>Total asset value</Text><PressableScale onPress={()=>setHidden(v=>!v)}><Text style={home.eye}>{hidden?'◉':'◉̸'}</Text></PressableScale></View>
   <View style={home.balanceRow}>
    <View style={{flex:1}}>
     <View style={home.balanceAmountRow}><Text style={home.balanceAmount}>{accountLabel}</Text><Text style={home.currency}>USDT⌄</Text></View>
     <Text style={home.balanceSub}>{balanceLabel}</Text>
     <Text style={home.modeTag}>{isLive?'LIVE ACCOUNT':'DEMO ACCOUNT'} · {marketReady?'MARKET FEED CONNECTED':'MARKET FEED CHECKING'}</Text>
    </View>
    <PressableScale onPress={()=>Alert.alert('Add funds','Funding and deposits will be added when the account funding service is enabled. Your current account remains in Demo mode.')} style={home.addFunds}><Text style={home.addFundsText}>Add funds</Text></PressableScale>
   </View>
  </View>

  <View style={home.shortcutRow}>
   {shortcuts.map(item=><PressableScale key={item.name} onPress={()=>showService(item.name)} style={home.shortcut}>
    <Text style={home.shortcutIcon}>{item.icon}</Text><Text style={home.shortcutName}>{item.name}</Text>{item.sub?<Text style={home.shortcutSub}>{item.sub}</Text>:null}
   </PressableScale>)}
  </View>

  <View style={home.featureGrid}>
   {featuredData.map(item=>{
      return <PressableScale key={item.symbol} onPress={()=>item.symbol==='BTCUSDT'||item.symbol==='XAUTUSDT'?openPair({venue:'BITGET',symbol:item.symbol}):Alert.alert(item.name+' · '+item.kind,'A live '+item.kind.toLowerCase()+' data provider is not connected yet. No indicative or stale price is shown.')} style={home.featureCard}>
     <View style={home.featureHead}><Text style={home.featureName}>{item.name}</Text><Text style={home.featureKind}>{item.kind}</Text><View style={{flex:1}}/><Text style={[home.featureIcon,{color:item.isAvailable?C.cyan:C.muted}]}>{item.icon}</Text></View>
     <Text style={home.featurePrice}>{item.price??'—'}</Text>
     <Text style={[home.featureChange,{color:item.isAvailable?(positive?C.cyan:C.pink):C.muted}]}>{item.isAvailable?'LIVE · BITGET':'DATA FEED NOT CONNECTED'}</Text>
    </PressableScale>
   })}
  </View>

  <PressableScale onPress={()=>Alert.alert('Onchain trading challenge','Campaign registration and reward distribution are not connected in this release.')} style={home.promo}>
   <View style={home.promoArt}><Text style={home.promoSol}>◎</Text><Text style={home.promoInfinity}>∞</Text></View>
   <View style={{flex:1}}><Text style={home.promoEyebrow}>Onchain trading challenge · SOL</Text><Text style={home.promoTitle}>Register and trade to share 50,000 USDT</Text><Text style={home.promoSub}>Promotional campaign preview</Text></View>
   <Text style={home.promoCount}>2/8</Text>
  </PressableScale>

  <View style={home.marketTabs}>
   {categories.map(item=><PressableScale key={item} onPress={()=>setCategory(item)} style={home.category}><Text style={[home.categoryText,category===item&&home.categoryActive]}>{item}</Text>{category===item?<View style={home.categoryUnderline}/>:null}</PressableScale>)}
  </View>
  <View style={home.tableHeader}>
   <Text style={[home.tableHeading,{flex:1.4}]}>Coin/Volume</Text>
   <PressableScale onPress={()=>setSortPrice(v=>v==='desc'?'asc':'desc')} style={home.sortHead}><Text style={home.tableHeading}>Price {sortPrice==='desc'?'↕':'↑'}</Text></PressableScale>
   <PressableScale onPress={()=>Alert.alert('Change sorting','The connected Bitget snapshot currently provides last prices but not 24-hour percentage changes. Change sorting will be available when that market field is supplied.')} style={home.sortHead}><Text style={home.tableHeading}>Change ↕</Text></PressableScale>
  </View>
  {category==='Stocks'||category==='Commodities'?<View style={home.emptyState}><Text style={home.emptyTitle}>{category} market data</Text><Text style={home.emptyText}>The home layout is ready. A verified {category.toLowerCase()} market-data provider will be connected in the next phase.</Text></View>
  :category==='Spot'?<View style={home.emptyState}><Text style={home.emptyTitle}>Spot markets</Text><Text style={home.emptyText}>No Bitget spot catalogue is connected yet. Perpetual futures remain available under Futures.</Text></View>
  :listing.length===0?<View style={home.emptyState}><Text style={home.emptyTitle}>No matching markets</Text><Text style={home.emptyText}>Try another search or add a pair from Markets.</Text></View>
  :listing.map(pair=>{
   const tick=market?.ticks?.find(t=>t.symbol===pair.symbol);
   const price=tick?formatPrice(Number(tick.price_i)/SCALE):'—';
   const fresh=Boolean(tick&&Date.now()-Date.parse(tick.event_time)>=0&&Date.now()-Date.parse(tick.event_time)<=45000);
   return <PressableScale key={pair.venue+'-'+pair.symbol} onPress={()=>openPair(pair)} style={home.marketRow}>
    <View style={home.coinCell}><View style={home.coinBadge}><Text style={home.coinBadgeText}>{pair.symbol.startsWith('BTC')?'₿':pair.symbol.startsWith('XAUT')?'Au':pair.symbol.startsWith('SOPH')?'S':'◈'}</Text></View><View style={{flex:1}}><View style={home.symbolLine}><Text style={home.symbolText}>{pairName(pair.symbol)}</Text>{category==='Futures'?<Text style={home.perpBadge}>Perp</Text>:null}</View><Text style={home.volumeText}>{fresh?'LIVE MARKET DATA':'Waiting for market feed'} · {pair.venue}</Text></View></View>
    <View style={home.priceCell}><Text style={home.priceText}>{price}</Text><Text style={home.priceHint}>{tick?'Last traded price':'No live quote'}</Text></View>
    <View style={home.changeCell}><Text style={home.changeUnavailable}>—</Text></View>
   </PressableScale>
  })}
  <View style={home.footerSpace}/>
 </>;
}

function marketWatchPairs(pairs:WatchPair[],_ticks:unknown[]):WatchPair[]{return pairs.filter(p=>p.symbol.endsWith('USDT'));}

const home={
 topBar:{flexDirection:'row' as const,alignItems:'center' as const,gap:9,marginBottom:26},
 stopNotice:{backgroundColor:'#32131f',borderWidth:1,borderColor:'#8e214b',borderRadius:12,padding:11,marginBottom:15},
 stopTitle:{color:'#ff6b9f',fontSize:12,fontWeight:'800' as const},
 stopText:{color:'#f5c3d4',fontSize:11,marginTop:3},
 profile:{width:42,height:42,borderRadius:13,backgroundColor:'#f8fafc',alignItems:'center' as const,justifyContent:'center' as const},
 profileGlyph:{color:'#08090b',fontSize:20,fontWeight:'900' as const},
 searchBox:{flex:1,minWidth:0,height:44,backgroundColor:'#1b1c20',borderRadius:13,flexDirection:'row' as const,alignItems:'center' as const,paddingHorizontal:12},
 searchIcon:{color:'#92959b',fontSize:26,marginRight:7},
 searchInput:{flex:1,color:'#f8fafc',fontSize:14,paddingVertical:0},
 stockButton:{height:42,paddingHorizontal:11,borderRadius:22,backgroundColor:'#1b1c20',flexDirection:'row' as const,alignItems:'center' as const,gap:5},
 stockGlyph:{color:'#fff',fontSize:17},
 stockText:{color:'#fff',fontSize:13,fontWeight:'700' as const},
 bell:{width:30,alignItems:'center' as const,justifyContent:'center' as const},
 bellGlyph:{color:'#fff',fontSize:23},
 balanceBlock:{marginBottom:24},
 balanceLabelRow:{flexDirection:'row' as const,alignItems:'center' as const,gap:9},
 mutedTitle:{color:'#a0a1a5',fontSize:16},
 eye:{color:'#c7c9cd',fontSize:18},
 balanceRow:{flexDirection:'row' as const,alignItems:'center' as const,marginTop:10,gap:10},
 balanceAmountRow:{flexDirection:'row' as const,alignItems:'flex-end' as const,gap:9},
 balanceAmount:{color:'#fff',fontSize:33,fontWeight:'800' as const,letterSpacing:1},
 currency:{color:'#fff',fontSize:16,fontWeight:'600' as const,paddingBottom:4},
 balanceSub:{color:'#999',fontSize:12,marginTop:9},
 modeTag:{color:'#777b82',fontSize:9,fontWeight:'700' as const,letterSpacing:1,marginTop:6},
 addFunds:{backgroundColor:'#fff',borderRadius:12,paddingHorizontal:18,paddingVertical:13},
 addFundsText:{color:'#101114',fontSize:14,fontWeight:'700' as const},
 shortcutRow:{flexDirection:'row' as const,justifyContent:'space-between' as const,marginBottom:25,gap:4},
 shortcut:{flex:1,minWidth:0,alignItems:'center' as const,justifyContent:'center' as const},
 shortcutIcon:{color:'#fff',fontSize:25,fontWeight:'700' as const,height:34},
 shortcutName:{color:'#f6f6f7',fontSize:11,fontWeight:'600' as const,textAlign:'center' as const},
 shortcutSub:{color:'#f6f6f7',fontSize:11,textAlign:'center' as const},
 featureGrid:{flexDirection:'row' as const,flexWrap:'wrap' as const,gap:10,marginBottom:14},
 featureCard:{width:'48%' as const,flexGrow:1,minWidth:0,backgroundColor:'#191a1d',borderRadius:18,padding:13,minHeight:112,justifyContent:'space-between' as const},
 featureHead:{flexDirection:'row' as const,alignItems:'center' as const,flexWrap:'nowrap' as const},
 featureName:{color:'#f5f5f5',fontSize:14,fontWeight:'600' as const},
 featureKind:{color:'#85888e',fontSize:12,marginLeft:4},
 featureIcon:{fontSize:17,fontWeight:'800' as const},
 featurePrice:{color:'#fff',fontSize:24,fontWeight:'700' as const,marginTop:10,fontVariant:['tabular-nums'] as const},
 featureChange:{fontSize:10,fontWeight:'600' as const,marginTop:2},
 promo:{borderWidth:1,borderColor:'#303236',borderRadius:18,minHeight:112,padding:13,flexDirection:'row' as const,alignItems:'center' as const,gap:12,marginBottom:25,backgroundColor:'#08090b'},
 promoArt:{width:58,alignItems:'center' as const,justifyContent:'center' as const},
 promoSol:{color:'#fff',fontSize:30,fontWeight:'800' as const},
 promoInfinity:{color:'#9aa0a6',fontSize:42,lineHeight:42},
 promoEyebrow:{color:'#a4a6aa',fontSize:12,marginBottom:6},
 promoTitle:{color:'#fff',fontSize:15,fontWeight:'800' as const,lineHeight:19},
 promoSub:{color:'#767a81',fontSize:10,marginTop:5},
 promoCount:{color:'#d5d6d8',fontSize:12,alignSelf:'flex-start' as const},
 marketTabs:{flexDirection:'row' as const,alignItems:'center' as const,justifyContent:'space-between' as const,gap:13,marginBottom:22},
 category:{alignItems:'center' as const,gap:7},
 categoryText:{color:'#92949a',fontSize:14,fontWeight:'500' as const},
 categoryActive:{color:'#fff',fontWeight:'800' as const},
 categoryUnderline:{width:25,height:3,borderRadius:3,backgroundColor:'#fff'},
 tableHeader:{flexDirection:'row' as const,alignItems:'center' as const,marginBottom:8},
 tableHeading:{color:'#777b82',fontSize:12},
 sortHead:{width:82,alignItems:'flex-end' as const},
 marketRow:{flexDirection:'row' as const,alignItems:'center' as const,minHeight:76,gap:7,borderBottomWidth:1,borderBottomColor:'#161719'},
 coinCell:{flex:1.4,minWidth:0,flexDirection:'row' as const,alignItems:'center' as const,gap:9},
 coinBadge:{width:35,height:35,borderRadius:20,backgroundColor:'#283b45',alignItems:'center' as const,justifyContent:'center' as const},
 coinBadgeText:{color:'#dce9ec',fontSize:14,fontWeight:'800' as const},
 symbolLine:{flexDirection:'row' as const,alignItems:'center' as const,flexWrap:'wrap' as const,gap:5},
 symbolText:{color:'#f5f5f5',fontSize:13,fontWeight:'700' as const},
 perpBadge:{color:'#b6b8bc',borderColor:'#55585e',borderWidth:1,borderRadius:5,paddingHorizontal:5,paddingVertical:1,fontSize:9},
 volumeText:{color:'#888b91',fontSize:10,marginTop:3},
 priceCell:{width:82,alignItems:'flex-end' as const},
 priceText:{color:'#fff',fontSize:15,fontWeight:'700' as const,fontVariant:['tabular-nums'] as const},
 priceHint:{color:'#777b82',fontSize:9,marginTop:3},
 changeCell:{width:75,alignItems:'flex-end' as const},
 changeUnavailable:{color:'#777b82',fontSize:16,fontWeight:'700' as const},
 emptyState:{padding:20,borderRadius:14,backgroundColor:'#141517',marginBottom:14},
 emptyTitle:{color:'#fff',fontSize:14,fontWeight:'700' as const},
 emptyText:{color:'#96999f',fontSize:12,lineHeight:18,marginTop:5},
 footerSpace:{height:14},
};
