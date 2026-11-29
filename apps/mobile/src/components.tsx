import React from 'react';
import {Text,View} from 'react-native';
import {PressableScale} from './ui';
import {s} from './styles';
import {sentenceCase,titleCase} from './text';

/** Primary (blue) by default; `danger` is red, `neutral` is slate. Disabled buttons use the flat disabled colour. */
export function Button({title,onPress,danger=false,neutral=false,disabled=false}:{title:string;onPress:()=>void;danger?:boolean;neutral?:boolean;disabled?:boolean}){
  return <PressableScale disabled={disabled} onPress={onPress} accessibilityRole="button" accessibilityLabel={titleCase(title)} accessibilityState={{disabled}} style={[s.button,neutral&&s.neutral,danger&&s.danger,disabled&&s.disabledBtn]}><Text style={s.buttonText}>{titleCase(title)}</Text></PressableScale>;
}
export function Metric({label,value}:{label:string;value:string}){return <View style={s.metric}><Text style={s.muted}>{sentenceCase(label)}</Text><Text style={s.value}>{value}</Text></View>}
/** Card/section heading in the Command style. ALL-CAPS source strings are shown in Title Case. */
export function SectionTitle({children}:{children:React.ReactNode}){
  const kids=React.Children.map(children,c=>typeof c==='string'?titleCase(c):c);
  return <Text style={s.section} accessibilityRole="header">{kids}</Text>;
}
/** Small bold heading used inside notice cards. */
export function NoticeTitle({children,color}:{children:string;color:string}){
  return <Text style={{color,fontWeight:'600',fontSize:14}}>{titleCase(children)}</Text>;
}
