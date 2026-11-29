import React,{useCallback,useEffect,useState} from 'react';
import {Linking,Text,View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {C} from './theme';
import {s} from './styles';
import {Button,NoticeTitle,SectionTitle} from './components';
import {APK_URL,BUILD_INFO_URL,formatSize,parseBuildInfo,shortCommit,updateStatus,type BuildInfo,type UpdateStatus} from './updates';

export const CURRENT_BUILD:string|undefined=process.env.EXPO_PUBLIC_BUILD_COMMIT||undefined;
const DISMISS_KEY='update:dismissed-commit';

async function fetchLatest():Promise<BuildInfo|null>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
  try{
    const res=await fetch(BUILD_INFO_URL+'?t='+Date.now(),{signal:controller.signal,headers:{'Cache-Control':'no-cache'}});
    return res.ok?parseBuildInfo(await res.json()):null;
  }catch{return null}finally{clearTimeout(timer)}
}

export function useLatestBuild(){
  const[latest,setLatest]=useState<BuildInfo|null>(null),[checking,setChecking]=useState(false),[checked,setChecked]=useState(false);
  const check=useCallback(async()=>{setChecking(true);setLatest(await fetchLatest());setChecked(true);setChecking(false)},[]);
  useEffect(()=>{void check()},[check]);
  const status:UpdateStatus=updateStatus(CURRENT_BUILD,latest);
  return{latest,status,checking,checked,check};
}

/** Top-of-screen notice when a newer APK has been published. Dismissal is remembered per build. */
export function UpdateBanner(){
  const{latest,status}=useLatestBuild();
  const[dismissed,setDismissed]=useState<string|null>(null);
  useEffect(()=>{AsyncStorage.getItem(DISMISS_KEY).then(setDismissed).catch(()=>undefined)},[]);
  if(status!=='available'||!latest||dismissed===latest.commit)return null;
  return <View style={s.notice} accessibilityRole="alert">
    <NoticeTitle color={C.green}>UPDATE AVAILABLE</NoticeTitle>
    <Text style={s.muted}>Build {shortCommit(latest.commit)} · {formatSize(latest.sizeBytes)}. You are on {shortCommit(CURRENT_BUILD)}. Download it, then open the file to install over this app (Android may ask you to allow installs from your browser).</Text>
    <View style={{flexDirection:'row',gap:8,marginTop:6}}>
      <View style={{flex:1}}><Button title="DOWNLOAD UPDATE" onPress={()=>void Linking.openURL(APK_URL)}/></View>
      <View style={{flex:1}}><Button title="LATER" onPress={()=>{setDismissed(latest.commit);AsyncStorage.setItem(DISMISS_KEY,latest.commit).catch(()=>undefined)}}/></View>
    </View>
  </View>;
}

/** Manual check, shown on the Safety tab. */
export function AboutPanel(){
  const{latest,status,checking,checked,check}=useLatestBuild();
  const line=!CURRENT_BUILD?'Development build (version unknown).':checking?'Checking…':!checked?'':!latest?'Could not reach the update server.':status==='current'?'You have the latest build.':'A newer build is available.';
  return <View style={{marginTop:14}}>
    <SectionTitle>APP VERSION</SectionTitle>
    <View style={s.panel}>
      <Text style={{color:C.text,fontWeight:'800',fontSize:13}}>Build {shortCommit(CURRENT_BUILD)}</Text>
      <Text style={s.muted}>{line}</Text>
      <View style={{marginTop:8}}><Button title={checking?'CHECKING…':'CHECK FOR UPDATES'} onPress={()=>void check()} disabled={checking}/></View>
      {status==='available'?<View style={{marginTop:8}}><Button title="DOWNLOAD LATEST APK" onPress={()=>void Linking.openURL(APK_URL)}/></View>:null}
    </View>
  </View>;
}
