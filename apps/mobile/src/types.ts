import type React from 'react';
import type {Animated,ScrollView} from 'react-native';
import type {User} from 'firebase/auth';
import type {IntervalId,Venue} from './chartMath';
export type Controls={global?:{enabled:boolean;emergency_stop:boolean;reason?:string};strategies:Array<{strategy_id:string;enabled:boolean;implemented:boolean}>;account?:{mode:string;demo_balance_i:number;demo_equity_i:number;demo_starting_equity_i?:number;daily_realized_pnl_i:number;peak_equity_i:number};risk?:Record<string,string|number>};
export type LiveStatus={activeMode:string;demoAvailable:boolean;liveAvailable:boolean;liveOrderExecutionEnabled:boolean;ownerAllowed:boolean;environment:string;exchanges:Array<{venue:string;credentialsConfigured:boolean;connected:boolean;lastVerifiedAt:string|null;lastErrorCode:string|null;testnetExecutionAuthorized:boolean;testnetAuthorizationExpiresAt:string|null}>;note:string};
export type Position={id:string;symbol:string;side:string;venue?:string;quantity_i:number;entry_price_i:number;stop_price_i:number;take_profit_i?:number|null};
export type MarketInstrument={venue:"BITGET";symbol:string;baseAsset:string;quoteAsset:string;contractType:string;status:string;quantityStep:string|null;priceTick:string|null;maximumLeverage:string|null;selected?:number};
export type ProviderStatus={provider:string;label:string;status:string;configured:boolean;capabilities:string[];note?:string};
export type IntelligenceSource={provider:string;category:string;status:string;reason?:string;data?:unknown};
export type MarketTick={provider:string;symbol:string;price_i:number;bid_i:number|null;ask_i:number|null;event_time:string;received_at:string;ageMs:number};
export type IntelligenceOverview={symbol:string;generatedAt:string;marketTicks:Array<{venue:string;symbol:string;price_i:number;bid_i:number|null;ask_i:number|null;event_time:string}>;sources:IntelligenceSource[];note:string};
export type Tab='home'|'markets'|'trade'|'ai'|'safety'|'tradfi'|'assets';
export type Api=(path:string,method?:string,body?:unknown)=>Promise<any>;
type Set<T>=React.Dispatch<React.SetStateAction<T>>;
export type MarketSnapshot={provider:string;connected:boolean;feeds?:Array<{venue:string;symbol:string;status:string;ageMs:number|null}>;ticks:MarketTick[]};
export type AiStatus={enabled:boolean;configured:Array<{provider:string;model:string}>;remaining:number;dailyLimit:number};
export type AiResult={provider:string;model:string;answer:string;fallbackUsed:boolean;disclaimer:string};
export type AgentCycle={status:string;reason?:string;signals?:Array<{strategy:string;symbol:string;venue:string;side:string;confidence:number}>;orders?:Array<{status:string;strategy?:string;symbol?:string;venue?:string;reason?:string}>;note?:string};
export type WatchPair={venue:Venue;symbol:string};

/** Everything a tab screen needs. Built once in App.tsx and passed to each screen. */
export interface AppCtx{
  user:User;busy:boolean;error:string;pulse:Animated.Value;
  setActiveTab:(t:Tab)=>void;signOut:()=>void;
  api:Api;action:(fn:()=>Promise<unknown>)=>Promise<void>;
  controls:Controls|null;positions:Position[];liveStatus:LiveStatus|null;market:MarketSnapshot|null;
  marketInstruments:MarketInstrument[];watchlist:MarketInstrument[];
  marketVenue:Venue;setMarketVenue:Set<Venue>;marketSearch:string;setMarketSearch:Set<string>;
  marketSelected:MarketInstrument|null;setMarketSelected:Set<MarketInstrument|null>;
  chartVenue:Venue;setChartVenue:Set<Venue>;chartSymbol:string;setChartSymbol:Set<string>;
  chartInterval:IntervalId;setChartInterval:Set<IntervalId>;
  scrollRef:React.RefObject<ScrollView|null>;
  aiStatus:AiStatus|null;dataProviders:ProviderStatus[];
  intelSymbol:string;setIntelSymbol:Set<string>;intelligence:IntelligenceOverview|null;setIntelligence:Set<IntelligenceOverview|null>;
  aiQuestion:string;setAiQuestion:Set<string>;aiResult:AiResult|null;setAiResult:Set<AiResult|null>;
  agentCycle:AgentCycle|null;setAgentCycle:Set<AgentCycle|null>;
  global:Controls['global'];enabledStrategies:number;visibleMarkets:MarketInstrument[];
  homeWatchPairs:WatchPair[];chartPairs:WatchPair[];
}
