import React from 'react';
import {Text,View} from 'react-native';
import {PressableScale} from './ui';
import {s} from './styles';
export function Button({title,onPress,danger=false,disabled=false}:{title:string;onPress:()=>void;danger?:boolean;disabled?:boolean}){return <PressableScale disabled={disabled} onPress={onPress} style={[s.button,danger&&s.danger,disabled&&{opacity:.45}]}><Text style={s.buttonText}>{title}</Text></PressableScale>}
export function Metric({label,value}:{label:string;value:string}){return <View style={s.metric}><Text style={s.muted}>{label}</Text><Text style={s.value}>{value}</Text></View>}
