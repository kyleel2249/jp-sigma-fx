import React,{useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import {reload,sendEmailVerification,type User} from 'firebase/auth';
import {C} from './theme';
import {s} from './styles';
import {Button} from './components';
import {authErrorMessage} from './validation';

const COOLDOWN_S=60;

/** Shown until the signed-in account has verified its email. Informational: the server decides what an unverified account may do. */
export function VerifyBanner({user,onChanged}:{user:User;onChanged:()=>void}){
  const[busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[cooldown,setCooldown]=useState(0);
  useEffect(()=>{if(cooldown<=0)return;const t=setTimeout(()=>setCooldown(c=>c-1),1000);return()=>clearTimeout(t)},[cooldown]);
  async function resend(){
    setBusy(true);setMsg('');
    try{await sendEmailVerification(user);setMsg('Verification email sent to '+(user.email??'your address')+'.');setCooldown(COOLDOWN_S)}
    catch(e){setMsg(authErrorMessage(e))}finally{setBusy(false)}
  }
  async function check(){
    setBusy(true);setMsg('');
    try{await reload(user);onChanged();if(!user.emailVerified)setMsg('Not verified yet. Open the link in the email, then try again.')}
    catch(e){setMsg(authErrorMessage(e))}finally{setBusy(false)}
  }
  return <View style={s.notice} accessibilityRole="alert">
    <Text style={{color:C.amber,fontWeight:'900',fontSize:11}}>VERIFY YOUR EMAIL</Text>
    <Text style={s.muted}>Confirm {user.email??'your email'} to secure account recovery.</Text>
    {msg?<Text style={[s.muted,{color:C.text}]}>{msg}</Text>:null}
    <View style={{flexDirection:'row',gap:8,marginTop:6}}>
      <View style={{flex:1}}><Button title={cooldown>0?'RESEND IN '+cooldown+'s':'RESEND EMAIL'} onPress={()=>void resend()} disabled={busy||cooldown>0}/></View>
      <View style={{flex:1}}><Button title="I'VE VERIFIED" onPress={()=>void check()} disabled={busy}/></View>
    </View>
  </View>;
}
