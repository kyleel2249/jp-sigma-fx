import React,{useCallback,useEffect,useState} from 'react';
import {Text,TextInput,View} from 'react-native';
import {C} from './theme';
import {sentenceCase} from './text';
import {s} from './styles';
import {Button,NoticeTitle,SectionTitle} from './components';
import {PressableScale} from './ui';
import type {Api} from './types';
import {groupKeys,type KeyStatus,type KeysResponse} from './keys';

/** Owner-only API key manager. Secret values are sent once over HTTPS to the Worker, stored encrypted there, and never kept on this device. */
export function KeysPanel({api}:{api:Api}){
  const[data,setData]=useState<KeysResponse|null>(null),[open,setOpen]=useState<string|null>(null),[draft,setDraft]=useState('');
  const[busy,setBusy]=useState(false),[msg,setMsg]=useState('');
  const load=useCallback(async()=>{try{setData(await api('/v1/admin/keys'))}catch{setData(null)}},[api]);
  useEffect(()=>{void load()},[load]);
  if(!data||!data.ownerAllowed)return null;

  const toggle=(name:string)=>{setOpen(o=>o===name?null:name);setDraft('');setMsg('')};
  async function save(k:KeyStatus,value:string){
    setBusy(true);setMsg('');
    try{await api('/v1/admin/keys','PUT',{name:k.name,value});setDraft('');setOpen(null);setMsg(k.label+' saved.');await load()}
    catch(e){setMsg(e instanceof Error?e.message:'Could not save.')}finally{setBusy(false)}
  }
  async function remove(k:KeyStatus){
    setBusy(true);setMsg('');
    try{await api('/v1/admin/keys/'+k.name,'DELETE');setOpen(null);setMsg(k.label+' removed from the app.');await load()}
    catch(e){setMsg(e instanceof Error?e.message:'Could not remove.')}finally{setBusy(false)}
  }

  return <View style={{marginTop:14}}>
    <SectionTitle>API KEYS & INTEGRATIONS</SectionTitle>
    <Text style={s.muted}>Keys are encrypted on the server and never stored on this phone. Values are write-only: they cannot be read back. Use trade-only, no-withdrawal, IP-restricted keys for exchanges.</Text>
    {!data.encryptionConfigured?<View style={s.notice}><NoticeTitle color={C.amber}>ONE-TIME SERVER SETUP NEEDED</NoticeTitle><Text style={s.muted}>Add a Cloudflare Worker secret named SECRETS_ENCRYPTION_KEY (32+ random characters) to save API keys here. AI settings can be changed without it.</Text></View>:null}
    {msg?<Text style={[s.muted,{color:C.text,marginVertical:6}]} accessibilityLiveRegion="polite">{msg}</Text>:null}
    {groupKeys(data.keys).map(g=><View key={g.group} style={{marginTop:10}}>
      <Text style={{color:C.accent,fontSize:13,fontWeight:'600'}}>{g.group}</Text>
      {g.items.map(k=>{
        const status=k.configured?(k.source==='app'?'SET IN APP':'SET IN CLOUDFLARE'):'NOT SET';
        const isOpen=open===k.name;
        const canSaveSecret=k.kind==='secret'&&data.encryptionConfigured;
        return <View key={k.name} style={{borderTopWidth:1,borderColor:C.border,paddingVertical:8}}>
          <PressableScale accessibilityRole="button" accessibilityLabel={k.label+', '+status} accessibilityState={{expanded:isOpen}} onPress={()=>toggle(k.name)}>
            <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
              <View style={{flex:1}}><Text style={{color:C.text,fontWeight:'800',fontSize:13}}>{k.label}</Text>
                <Text style={s.muted}>{k.kind==='setting'&&k.value?k.value:k.hint??''}</Text></View>
              <Text style={{color:k.configured?C.accent:C.muted,fontSize:12,fontWeight:'700'}}>{status}</Text>
            </View>
          </PressableScale>
          {isOpen?<View style={{marginTop:8}}>
            {k.kind==='setting'&&k.options?<View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
              {k.options.map(o=><PressableScale key={o} accessibilityRole="button" accessibilityState={{selected:k.value===o}} onPress={()=>void save(k,o)} style={{paddingVertical:7,paddingHorizontal:12,borderRadius:8,borderWidth:1,borderColor:k.value===o?C.green:'#334',opacity:busy?0.5:1}}><Text style={{color:k.value===o?C.green:C.text,fontWeight:'800',fontSize:11}}>{o}</Text></PressableScale>)}
            </View>:<>
              <TextInput value={draft} onChangeText={setDraft} placeholder={k.kind==='secret'?'Paste '+k.label+' key':'Value'} placeholderTextColor={C.muted} secureTextEntry={k.kind==='secret'} autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" accessibilityLabel={k.label+' value'} style={s.input}/>
              {k.kind==='secret'&&!canSaveSecret?<Text style={s.muted}>Server encryption key not configured yet.</Text>:null}
              <Button title={busy?'SAVING':'SAVE'} onPress={()=>void save(k,draft)} disabled={busy||draft.trim().length===0||(k.kind==='secret'&&!canSaveSecret)}/>
            </>}
            {k.source==='app'?<View style={{marginTop:6}}><Button title="REMOVE FROM APP" onPress={()=>void remove(k)} disabled={busy}/></View>:null}
          </View>:null}
        </View>;
      })}
    </View>)}
  </View>;
}
