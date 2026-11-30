import React from 'react';
import {Text,View} from 'react-native';
import {SectionTitle} from '../components';
import {C} from '../theme';
import {s} from '../styles';
import {KeysPanel} from '../KeysPanel';
import {Mt5Panel} from '../Mt5Panel';
import {AboutPanel} from '../UpdateCheck';
import type {AppCtx} from '../types';

export function SafetyScreen({ctx}:{ctx:AppCtx}){
 const{controls,global,api}=ctx;
 return <>
 <SectionTitle>CAPITAL PROTECTION & SAFETY</SectionTitle><View style={s.panel}>
 <View style={s.row}><Text style={s.label}>Global bot status</Text><Text style={[s.status,!global?.enabled&&{color:C.amber}]}>{global?.enabled?'ACTIVE':'PAUSED'}</Text></View>
 <View style={s.row}><Text style={s.label}>Emergency stop</Text><Text style={[s.status,global?.emergency_stop?{color:C.red}:{color:C.green}]}>{global?.emergency_stop?'ENGAGED':'NOT ENGAGED'}</Text></View>
 <View style={s.row}><Text style={s.label}>Live real-money orders</Text><Text style={[s.status,{color:C.amber}]}>LOCKED</Text></View>
 {Object.entries(controls?.risk??{}).map(([key,value])=><View style={s.row} key={key}><Text style={s.label}>{key.replace(/_/g,' ').toUpperCase()}</Text><Text style={s.status}>{String(value)}</Text></View>)}
 <Text style={s.muted}>Risk settings shown here are server-reported values. The exchange live-trading lock above is unchanged. MetaTrader 5 orders are managed in the owner-only MT5 section below.</Text></View>
 
 <Mt5Panel api={api}/>
 <KeysPanel api={api}/>
 <AboutPanel/>
 </>;
}
