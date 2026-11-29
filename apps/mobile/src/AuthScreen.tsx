import React,{useState} from 'react';
import {Pressable,Text,TextInput,View} from 'react-native';
import {createUserWithEmailAndPassword,sendEmailVerification,sendPasswordResetEmail,signInWithEmailAndPassword,type Auth} from 'firebase/auth';
import {C} from './theme';
import {s} from './styles';
import {Button,SectionTitle} from './components';
import {authErrorMessage,isValidEmail,passwordProblem} from './validation';

type Mode='signin'|'register'|'reset';

export function AuthScreen({auth}:{auth:Auth}){
  const[mode,setMode]=useState<Mode>('signin');
  const[email,setEmail]=useState(''),[password,setPassword]=useState(''),[showPassword,setShowPassword]=useState(false);
  const[busy,setBusy]=useState(false),[error,setError]=useState(''),[info,setInfo]=useState('');
  const switchMode=(m:Mode)=>{setMode(m);setError('');setInfo('')};

  async function submit(){
    setError('');setInfo('');
    if(!isValidEmail(email)){setError('Enter a valid email address.');return}
    if(mode==='register'){const problem=passwordProblem(password);if(problem){setError(problem);return}}
    setBusy(true);
    try{
      if(mode==='reset'){
        await sendPasswordResetEmail(auth,email.trim());
        // Same message whether or not the account exists, so the form cannot be used to probe for registered emails.
        setInfo('If an account exists for that address, a password reset link is on its way. Check your inbox and spam folder.');
      }else if(mode==='register'){
        const cred=await createUserWithEmailAndPassword(auth,email.trim(),password);
        await sendEmailVerification(cred.user).catch(()=>undefined);
      }else await signInWithEmailAndPassword(auth,email.trim(),password);
    }catch(e){
      if(mode==='reset'&&(e as {code?:string}).code!=='auth/too-many-requests'&&(e as {code?:string}).code!=='auth/network-request-failed')
        setInfo('If an account exists for that address, a password reset link is on its way. Check your inbox and spam folder.');
      else setError(authErrorMessage(e));
    }finally{setBusy(false)}
  }

  const title=mode==='register'?'CREATE ACCOUNT':mode==='reset'?'RESET PASSWORD':'SIGN IN';
  const canSubmit=!busy&&email.length>0&&(mode==='reset'||password.length>0);
  return <View style={s.authPage}>
    <Text style={s.eyebrow}>AUTONOMOUS SCALPING PLATFORM</Text>
    <Text style={s.brand}>JP SIGMA <Text style={{color:C.accent}}>FX</Text></Text>
    <SectionTitle>{title}</SectionTitle>
    <TextInput value={email} onChangeText={setEmail} placeholder="Email address" placeholderTextColor={C.muted} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="emailAddress" accessibilityLabel="Email address" style={s.input}/>
    {mode!=='reset'?<View style={s.passwordRow}>
      <TextInput value={password} onChangeText={setPassword} placeholder={mode==='register'?'Password (8+ characters, letters and numbers)':'Password'} placeholderTextColor={C.muted} secureTextEntry={!showPassword} autoCapitalize="none" autoCorrect={false} textContentType={mode==='register'?'newPassword':'password'} accessibilityLabel="Password" style={s.passwordInput}/>
      <Pressable accessibilityRole="button" accessibilityLabel={showPassword?'Hide password':'Show password'} accessibilityState={{selected:showPassword}} onPress={()=>setShowPassword(v=>!v)} style={s.passwordToggle}><Text style={s.passwordToggleText}>{showPassword?'HIDE':'SHOW'}</Text></Pressable>
    </View>:null}
    {error?<Text style={s.error} accessibilityLiveRegion="polite">{error}</Text>:null}
    {info?<Text style={[s.muted,{color:C.green,marginBottom:12}]} accessibilityLiveRegion="polite">{info}</Text>:null}
    <Button title={busy?'PLEASE WAIT':mode==='reset'?'SEND RESET LINK':title} onPress={()=>void submit()} disabled={!canSubmit}/>
    {mode==='signin'?<Pressable accessibilityRole="button" onPress={()=>switchMode('reset')}><Text style={s.link}>Forgot your password?</Text></Pressable>:null}
    <Pressable accessibilityRole="button" onPress={()=>switchMode(mode==='register'?'signin':mode==='reset'?'signin':'register')}><Text style={s.link}>{mode==='signin'?'New here? Create an account':mode==='register'?'Already registered? Sign in':'Back to sign in'}</Text></Pressable>
  </View>;
}
