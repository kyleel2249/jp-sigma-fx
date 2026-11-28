import { MONEY_SCALE } from "./risk.js";

const BPS = 10_000n;

export interface SizingInput {
  equityI: number;
  entryPriceI: number;
  stopPriceI: number;
  requestedRiskBps: number;
  hardMaxRiskBps: number;
  maxNotionalBps: number;
  currentExposureI: number;
  quantityStep: string;
  minimumQuantity: string;
  maximumQuantity: string;
}

export type SizingResult =
  | { approved: true; quantity: string; riskBudgetI: string; estimatedRiskI: string; notionalI: string; riskBps: number }
  | { approved: false; code: string; reason: string };

function decimalToScaled(value: string): bigint {
  if (!/^(0|[1-9][0-9]*)(?:\\.([0-9]{1,10}))?$/.test(value)) throw new Error("INVALID_DECIMAL");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * MONEY_SCALE + BigInt(fraction.padEnd(10, "0"));
}
function scaledToDecimal(value: bigint): string {
  const whole = value / MONEY_SCALE;
  const fraction = (value % MONEY_SCALE).toString().padStart(10, "0").replace(/0+$/, "");
  return fraction ? whole + "." + fraction : whole.toString();
}
function safe(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }

/** Position sizing is deterministic and rounds quantity down to the exchange step. */
export function calculatePositionSize(input: SizingInput): SizingResult {
  const fields = [input.equityI,input.entryPriceI,input.stopPriceI,input.requestedRiskBps,input.hardMaxRiskBps,input.maxNotionalBps,input.currentExposureI];
  if (!fields.every(safe) || input.equityI <= 0 || input.entryPriceI <= 0 ||
      input.stopPriceI <= 0 || input.entryPriceI === input.stopPriceI ||
      input.requestedRiskBps <= 0 || input.hardMaxRiskBps <= 0 ||
      input.hardMaxRiskBps > 200 || input.maxNotionalBps <= 0 ||
      input.maxNotionalBps > 100_000) {
    return { approved:false, code:"INVALID_SIZING_INPUT", reason:"Sizing inputs are invalid or outside hard safety bounds." };
  }
  let step: bigint, minimum: bigint, maximum: bigint;
  try {
    step=decimalToScaled(input.quantityStep);
    minimum=decimalToScaled(input.minimumQuantity);
    maximum=decimalToScaled(input.maximumQuantity);
  } catch {
    return { approved:false, code:"INVALID_CONTRACT_RULES", reason:"Exchange quantity rules are invalid." };
  }
  if (step<=0n || minimum<=0n || maximum<minimum) return { approved:false, code:"INVALID_CONTRACT_RULES", reason:"Exchange quantity rules are inconsistent." };
  const riskBps=Math.min(input.requestedRiskBps,input.hardMaxRiskBps);
  const riskBudget=BigInt(input.equityI)*BigInt(riskBps)/BPS;
  const distance=BigInt(Math.abs(input.entryPriceI-input.stopPriceI));
  const rawQuantity=riskBudget*MONEY_SCALE/distance;
  const notionalCap=BigInt(input.equityI)*BigInt(input.maxNotionalBps)/BPS;
  const remaining=notionalCap-BigInt(input.currentExposureI);
  if (remaining<=0n) return {approved:false,code:"PORTFOLIO_EXPOSURE_LIMIT",reason:"No portfolio notional capacity remains."};
  const byNotional=remaining*MONEY_SCALE/BigInt(input.entryPriceI);
  const capped=rawQuantity<byNotional?rawQuantity:byNotional;
  const quantity=capped/step*step;
  if (quantity<minimum) return {approved:false,code:"BELOW_MINIMUM_QUANTITY",reason:"Risk and exposure limits permit less than the exchange minimum quantity."};
  const finalQuantity=quantity>maximum?maximum/step*step:quantity;
  if (finalQuantity<minimum) return {approved:false,code:"BELOW_MINIMUM_QUANTITY",reason:"The exchange maximum and quantity step are incompatible."};
  const estimatedRisk=distance*finalQuantity/MONEY_SCALE;
  const notional=BigInt(input.entryPriceI)*finalQuantity/MONEY_SCALE;
  return {approved:true,quantity:scaledToDecimal(finalQuantity),riskBudgetI:riskBudget.toString(),
    estimatedRiskI:estimatedRisk.toString(),notionalI:notional.toString(),riskBps};
}

export interface AdaptiveRiskInput {
  configuredRiskBps: number;
  hardMaxRiskBps: number;
  drawdownBps: number;
  consecutiveLosses: number;
}
/** Adaptation can only reduce configured risk; it can never raise the hard cap. */
export function adaptiveRiskBps(input: AdaptiveRiskInput): number {
  const values=[input.configuredRiskBps,input.hardMaxRiskBps,input.drawdownBps,input.consecutiveLosses];
  if (!values.every(Number.isSafeInteger) || input.configuredRiskBps<1 ||
      input.hardMaxRiskBps<1 || input.hardMaxRiskBps>200 ||
      input.drawdownBps<0 || input.consecutiveLosses<0) return 0;
  let risk=Math.min(input.configuredRiskBps,input.hardMaxRiskBps);
  if (input.drawdownBps>=200) risk=Math.floor(risk/2);
  else if (input.drawdownBps>=100) risk=Math.floor(risk*3/4);
  if (input.consecutiveLosses>=5) risk=Math.floor(risk/2);
  else if (input.consecutiveLosses>=3) risk=Math.floor(risk*3/4);
  return Math.max(0,risk);
}

export interface AtrStopInput { side:"BUY"|"SELL"; entryPriceI:number; atrI:number; atrMultiplierBps:number; priceTickI:number; }
export function calculateAtrStop(input:AtrStopInput): {stopPriceI:number; distanceI:number} | null {
  if (![input.entryPriceI,input.atrI,input.atrMultiplierBps,input.priceTickI].every(Number.isSafeInteger) ||
      input.entryPriceI<=0 || input.atrI<=0 || input.atrMultiplierBps<=0 ||
      input.atrMultiplierBps>100_000 || input.priceTickI<=0) return null;
  const rawDistance=BigInt(input.atrI)*BigInt(input.atrMultiplierBps)/BPS;
  const ticks=(rawDistance+BigInt(input.priceTickI)-1n)/BigInt(input.priceTickI);
  const distance=ticks*BigInt(input.priceTickI);
  const stop=BigInt(input.entryPriceI)+(input.side==="BUY"?-distance:distance);
  if (stop<=0n || stop>BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {stopPriceI:Number(stop),distanceI:Number(distance)};
}

export function rewardRiskRatio(entryPriceI:number,stopPriceI:number,takeProfitPriceI:number,side:"BUY"|"SELL"):number|null {
  if (![entryPriceI,stopPriceI,takeProfitPriceI].every(Number.isSafeInteger) ||
      entryPriceI<=0 || stopPriceI<=0 || takeProfitPriceI<=0) return null;
  const risk=side==="BUY"?entryPriceI-stopPriceI:stopPriceI-entryPriceI;
  const reward=side==="BUY"?takeProfitPriceI-entryPriceI:entryPriceI-takeProfitPriceI;
  return risk>0 && reward>0 ? Number((BigInt(reward)*1_000_000n/BigInt(risk)))/1_000_000 : null;
}

export type IntentState = "CREATED"|"SUBMITTING"|"SUBMITTED"|"PROTECTED"|"FAILED"|"UNKNOWN";
const transitions:Record<IntentState,readonly IntentState[]> = {
  CREATED:["SUBMITTING","FAILED"], SUBMITTING:["SUBMITTED","FAILED","UNKNOWN"],
  SUBMITTED:["PROTECTED","FAILED","UNKNOWN"], PROTECTED:[], FAILED:[], UNKNOWN:["SUBMITTED","PROTECTED","FAILED"],
};
/** UNKNOWN may only leave after external reconciliation has established the outcome. */
export function canTransitionIntent(from:IntentState,to:IntentState,reconciled=false):boolean {
  if (from==="UNKNOWN" && !reconciled) return false;
  return transitions[from].includes(to);
}
