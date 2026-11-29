import React from 'react';
import {Pressable,Text,TextInput,View} from 'react-native';
import {C} from '../theme';
import {s} from '../styles';
import {Button,SectionTitle} from '../components';
import {summarizeSource} from '../format';
import type {AppCtx} from '../types';

export function AiScreen({ctx}:{ctx:AppCtx}){
 const{action,aiQuestion,aiResult,aiStatus,api,busy,controls,dataProviders,intelSymbol,intelligence,market,marketSelected,marketVenue,setAiQuestion,setAiResult,setIntelSymbol,setIntelligence}=ctx;
 return <>
 <SectionTitle>MARKET INTELLIGENCE PROVIDERS</SectionTitle><View style={s.panel}>{dataProviders.map(p=><View key={p.provider} style={s.control}><View style={s.copy}><Text style={s.label}>{p.label}</Text><Text style={s.muted}>{p.capabilities.join(' · ')}</Text>{p.note?<Text style={s.muted}>{p.note}</Text>:null}</View><Text style={[s.status,(p.status==='NOT_CONFIGURED'||p.status==='SAFE_MANUAL_SETUP'||p.status==='ADAPTER_PENDING')&&{color:C.amber}]}>{p.status.replace(/_/g,' ')}</Text></View>)}</View>
 <SectionTitle>LIVE MARKET INTELLIGENCE</SectionTitle><View style={s.panel}>
 <Text style={s.muted}>On-demand snapshots from configured data providers. Select an instrument and request a fresh multi-source overview.</Text>
 <View style={{flexDirection:'row',gap:8,marginVertical:12}}>{(['BTCUSDT','SOPHUSDT','XAUTUSDT'] as const).map(symbol=><Pressable key={symbol} onPress={()=>{setIntelSymbol(symbol);setIntelligence(null)}} style={{flex:1,padding:10,borderRadius:8,borderWidth:1,borderColor:intelSymbol===symbol?C.primary:C.border,backgroundColor:intelSymbol===symbol?C.selBg:'transparent'}}><Text style={{color:intelSymbol===symbol?C.accent:C.muted,textAlign:'center',fontSize:12,fontWeight:'700'}}>{symbol.replace('USDT','')}</Text></Pressable>)}</View>
 <Button title={busy?'LOADING SOURCES…':'LOAD INTELLIGENCE OVERVIEW'} onPress={()=>void action(async()=>{const result=await api('/v1/intelligence/overview?symbol='+intelSymbol);setIntelligence(result)})} disabled={busy}/>
 {intelligence?<View style={{marginTop:10}}>
 <Text style={s.label}>{intelligence.symbol} · UPDATED {new Date(intelligence.generatedAt).toLocaleTimeString()}</Text>
 {intelligence.marketTicks.map(t=><Text key={t.venue+'-'+t.symbol} style={s.muted}>{t.venue} market feed · {t.event_time} · price {(t.price_i/10000000000).toFixed(6)}</Text>)}
 {intelligence.sources.map(source=><View key={source.provider+'-'+source.category} style={{paddingVertical:11,borderTopWidth:1,borderTopColor:C.border}}>
 <View style={s.row}><Text style={s.label}>{source.category}</Text><Text style={[s.status,source.status!=='AVAILABLE'&&{color:C.amber}]}>{source.status.replace(/_/g,' ')}</Text></View>
 {source.status==='AVAILABLE'?summarizeSource(source.provider,source.category,source.data).map((line,j)=><Text key={j} style={[s.muted,{color:C.text,lineHeight:18,marginTop:6}]}>{line}</Text>):<Text style={s.muted}>{source.reason??'Add the provider API key in Cloudflare Worker secrets to enable this feed.'}</Text>}
 </View>)}
 <Text style={s.muted}>{intelligence.note}</Text>
 <Button title={aiStatus?.enabled?'ASK AI TO EXPLAIN THESE FINDINGS':'LLM ANALYSIS NOT ENABLED'} onPress={()=>void action(async()=>{const context=intelligence.sources.filter(source=>source.status==='AVAILABLE').map(source=>source.category+': '+summarizeSource(source.provider,source.category,source.data).join('; ')).join('\\n').slice(0,850);const result=await api('/v1/ai/analyze','POST',{task:'MARKET_REVIEW',venue:'BINANCE',symbol:intelSymbol,question:('Explain these supplemental intelligence findings in plain language, separate facts from interpretation, and state limitations. '+context).slice(0,1200)});setAiResult(result)})} disabled={busy||!aiStatus?.enabled||!intelligence.marketTicks.some(t=>t.venue==='BINANCE'&&Date.now()-Date.parse(t.event_time)>=0&&Date.now()-Date.parse(t.event_time)<=45000)}/>
 </View>:null}
 </View>
 <SectionTitle>LLM ANALYSIS ASSISTANT</SectionTitle><View style={s.panel}>
 <View style={s.row}><Text style={s.label}>LLM service</Text><Text style={[s.status,!aiStatus?.enabled&&{color:C.amber}]}>{aiStatus?.enabled?'ENABLED':'DISABLED'}</Text></View>
 <View style={s.row}><Text style={s.label}>Configured providers</Text><Text style={s.status}>{aiStatus?.configured?.map(p=>p.provider).join(', ')||'NONE'}</Text></View>
 <View style={s.row}><Text style={s.label}>Daily requests remaining</Text><Text style={s.status}>{aiStatus?aiStatus.remaining+'/'+aiStatus.dailyLimit:'—'}</Text></View>
 <Text style={s.muted}>Analysis-only. Models cannot place orders or override risk controls. Provider calls may incur charges.</Text>
 <TextInput value={aiQuestion} onChangeText={setAiQuestion} placeholder="Ask for a market review…" placeholderTextColor={C.muted} multiline style={[s.input,{minHeight:74,marginTop:12,textAlignVertical:'top'}]}/>
 <Button title={busy?'PLEASE WAIT':aiStatus?.enabled?marketSelected?'ANALYZE '+marketSelected.symbol+' · '+marketVenue:'SELECT A MARKET PAIR FIRST':'LLM NOT ENABLED'} onPress={()=>void action(async()=>{if(!marketSelected)throw new Error('Select a perpetual pair first');const result=await api('/v1/ai/analyze','POST',{task:'MARKET_REVIEW',venue:marketSelected.venue,symbol:marketSelected.symbol,question:aiQuestion});setAiResult(result)})} disabled={busy||!aiStatus?.enabled||!aiStatus?.configured?.length||!marketSelected||!market?.feeds?.some(f=>f.venue===marketSelected.venue&&f.symbol===marketSelected.symbol&&f.status==='FRESH')}/>
 {aiResult?<View style={{borderTopWidth:1,borderTopColor:C.border,paddingTop:12,marginTop:8}}><Text style={s.label}>{aiResult.provider} · {aiResult.model}{aiResult.fallbackUsed?' · FALLBACK':''}</Text><Text style={[s.muted,{color:C.text,marginTop:10,lineHeight:20}]}>{aiResult.answer}</Text><Text style={s.muted}>{aiResult.disclaimer}</Text></View>:null}
 </View>
 
 </>;
}
