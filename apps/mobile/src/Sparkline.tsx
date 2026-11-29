import React,{useState} from 'react';
import {View,type LayoutChangeEvent} from 'react-native';
import Svg,{Line,Path} from 'react-native-svg';
import {sparkPaths} from './spark';

/** Small area/line chart. `baseline` draws a dashed reference (e.g. the starting equity). */
export function Sparkline({values,height=70,color,baseline}:{values:number[];height?:number;color:string;baseline?:number}){
  const[w,setW]=useState(0);
  const p=sparkPaths(values,w,height);
  const by=baseline!==undefined&&p.max>p.min&&baseline>=p.min&&baseline<=p.max?height-3-((baseline-p.min)/(p.max-p.min))*(height-6):null;
  return <View onLayout={(e:LayoutChangeEvent)=>setW(e.nativeEvent.layout.width)} style={{height}} accessibilityRole="image" accessibilityLabel="Trend chart">
    {w>0&&p.line?<Svg width={w} height={height}>
      <Path d={p.area} fill={color} fillOpacity={0.12}/>
      {by!==null?<Line x1={0} x2={w} y1={by} y2={by} stroke="#65738B" strokeWidth={0.8} strokeDasharray="4 4"/>:null}
      <Path d={p.line} stroke={color} strokeWidth={1.8} fill="none"/>
    </Svg>:null}
  </View>;
}
