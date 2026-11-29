import React,{useCallback,useEffect,useState} from 'react';
import {Text,TextInput,View} from 'react-native';
import {C} from './theme';
import {s} from './styles';
import {Button,SectionTitle} from './components';
import {PressableScale} from './ui';
import {fmtMoney,signColor} from './stats';
import {MAX_TEXT,journaledShare,parseTags,stars,tagsText} from './journalMath';
import type {Api} from './types';

interface Entry{orderId:string;symbol:string;positionSide:'BUY'|'SELL';realizedPnlI:number;closedAt:string|null;notes:string;lessons:string;rating:number|null;tags:string[]}
const SCALE=1e10;

/** Notes, lessons, rating and tags for each closed demo trade, stored on the server. */
export function JournalPanel({api,openPositions}:{api:Api;openPositions:number}){
  const[entries,setEntries]=useState<Entry[]|null>(null),[error,setError]=useState(''),[open,setOpen]=useState<string|null>(null);
  const[notes,setNotes]=useState(''),[lessons,setLessons]=useState(''),[rating,setRating]=useState<number|null>(null),[tags,setTags]=useState('');
  const[busy,setBusy]=useState(false),[msg,setMsg]=useState('');
  const load=useCallback(async()=>{try{const r=await api('/v1/journal') as {entries:Entry[]};setEntries(r.entries);setError('')}catch(e){setError(e instanceof Error?e.message:'Could not load the journal')}},[api]);
  useEffect(()=>{void load()},[load,openPositions]);
  const expand=(e:Entry)=>{if(open===e.orderId){setOpen(null);return}setOpen(e.orderId);setNotes(e.notes);setLessons(e.lessons);setRating(e.rating);setTags(tagsText(e.tags));setMsg('')};
  async function save(e:Entry){
    setBusy(true);setMsg('');
    try{await api('/v1/journal/'+e.orderId,'PUT',{notes,lessons,rating,tags:parseTags(tags)});setMsg('Saved.');await load()}
    catch(err){setMsg(err instanceof Error?err.message:'Could not save')}finally{setBusy(false)}
  }
  if(entries&&entries.length===0)return null;
  return <View style={{marginTop:14}}>
    <SectionTitle>TRADE JOURNAL</SectionTitle>
    <View style={s.panel}>
      {error?<Text style={s.error}>{error}</Text>:null}
      {!entries&&!error?<Text style={s.muted}>Loading…</Text>:null}
      {entries?<Text style={s.muted}>{journaledShare(entries)}% of your last {entries.length} closed trades have notes. Reviewing losses is where most of the improvement comes from.</Text>:null}
      {entries?.map(e=>{
        const pnl=e.realizedPnlI/SCALE,isOpen=open===e.orderId;
        return <View key={e.orderId} style={{borderTopWidth:1,borderColor:C.border,paddingVertical:8,marginTop:8}}>
          <PressableScale accessibilityRole="button" accessibilityState={{expanded:isOpen}} onPress={()=>expand(e)}>
            <View style={{flexDirection:'row',justifyContent:'space-between'}}>
              <Text style={{color:C.text,fontWeight:'800',fontSize:13}}>{e.symbol.replace('USDT','')} <Text style={s.muted}>{e.positionSide==='BUY'?'LONG':'SHORT'} · {e.closedAt?new Date(e.closedAt).toLocaleDateString():''}</Text></Text>
              <Text style={{color:signColor(pnl,C.green,C.red,C.text),fontWeight:'700',fontSize:13}}>{fmtMoney(pnl)}</Text>
            </View>
            <Text style={s.muted}>{stars(e.rating)}{e.tags.length?'  #'+e.tags.join(' #'):''}{e.notes?'  ·  '+e.notes.slice(0,60):''}</Text>
          </PressableScale>
          {isOpen?<View style={{marginTop:8}}>
            <Text style={s.muted}>WHAT HAPPENED</Text>
            <TextInput value={notes} onChangeText={setNotes} multiline maxLength={MAX_TEXT} placeholder="Setup, entry reason, how it played out" placeholderTextColor={C.muted} accessibilityLabel="Trade notes" style={[s.input,{minHeight:64,textAlignVertical:'top'}]}/>
            <Text style={s.muted}>LESSON</Text>
            <TextInput value={lessons} onChangeText={setLessons} multiline maxLength={MAX_TEXT} placeholder="What would you do differently?" placeholderTextColor={C.muted} accessibilityLabel="Lesson learned" style={[s.input,{minHeight:48,textAlignVertical:'top'}]}/>
            <Text style={s.muted}>EXECUTION RATING</Text>
            <View style={{flexDirection:'row',gap:8,marginVertical:6}}>{[1,2,3,4,5].map(n=><PressableScale key={n} accessibilityRole="button" accessibilityLabel={n+' star'+(n>1?'s':'')} accessibilityState={{selected:rating===n}} onPress={()=>setRating(r=>r===n?null:n)} style={{flex:1,paddingVertical:8,borderRadius:8,borderWidth:1,borderColor:rating!==null&&n<=rating?C.amber:C.border,alignItems:'center'}}><Text style={{color:rating!==null&&n<=rating?C.amber:C.muted,fontWeight:'700'}}>{n}</Text></PressableScale>)}</View>
            <Text style={s.muted}>TAGS (comma separated, up to 5)</Text>
            <TextInput value={tags} onChangeText={setTags} autoCapitalize="none" placeholder="breakout, fomo" placeholderTextColor={C.muted} accessibilityLabel="Tags" style={s.input}/>
            {msg?<Text style={[s.muted,{color:C.text,marginBottom:6}]}>{msg}</Text>:null}
            <Button title={busy?'SAVING…':'SAVE ENTRY'} onPress={()=>void save(e)} disabled={busy}/>
          </View>:null}
        </View>;
      })}
    </View>
  </View>;
}
