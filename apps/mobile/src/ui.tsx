import React,{useEffect,useRef} from 'react';
import {Animated,Easing,Pressable,type PressableProps,type StyleProp,type ViewStyle} from 'react-native';

const AnimatedPressable=Animated.createAnimatedComponent(Pressable);

/** Pressable with a spring press-in/out scale. Layout styles apply to the pressable itself. */
export function PressableScale({style,scaleTo=0.96,onPressIn,onPressOut,...rest}:Omit<PressableProps,'style'>&{style?:StyleProp<ViewStyle>;scaleTo?:number}){
  const v=useRef(new Animated.Value(1)).current;
  const to=(n:number)=>Animated.spring(v,{toValue:n,useNativeDriver:true,speed:40,bounciness:6}).start();
  return <AnimatedPressable {...rest} onPressIn={e=>{to(scaleTo);onPressIn?.(e)}} onPressOut={e=>{to(1);onPressOut?.(e)}} style={[style,{transform:[{scale:v}]}]}/>;
}

/** Fade + slide-up on mount. Give it a changing `key` to replay (used for tab switches). */
export function FadeIn({children,delay=0,distance=10,style}:{children?:React.ReactNode;delay?:number;distance?:number;style?:StyleProp<ViewStyle>}){
  const v=useRef(new Animated.Value(0)).current;
  useEffect(()=>{Animated.timing(v,{toValue:1,duration:320,delay,easing:Easing.out(Easing.cubic),useNativeDriver:true}).start()},[v,delay]);
  return <Animated.View style={[style,{opacity:v,transform:[{translateY:v.interpolate({inputRange:[0,1],outputRange:[distance,0]})}]}]}>{children}</Animated.View>;
}
