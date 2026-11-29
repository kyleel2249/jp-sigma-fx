export const MAX_TAGS=5,MAX_TEXT=1000;
/** "Breakout, FOMO ,breakout" -> ["breakout","fomo"] (lower-cased, de-duplicated, valid characters only, max 5). */
export function parseTags(text:string):string[]{
  const out:string[]=[];
  for(const raw of text.split(',')){
    const t=raw.trim().toLowerCase();
    if(/^[a-z0-9 _-]{1,20}$/.test(t)&&!out.includes(t))out.push(t);
    if(out.length>=MAX_TAGS)break;
  }
  return out;
}
export const tagsText=(tags:string[]):string=>tags.join(', ');
export const stars=(n:number|null):string=>n?'★'.repeat(n)+'☆'.repeat(5-n):'';
/** Share of journaled trades, for a small completion hint. */
export const journaledShare=(entries:Array<{notes:string;lessons:string;rating:number|null}>):number=>
  entries.length?Math.round(entries.filter(e=>e.notes||e.lessons||e.rating).length/entries.length*100):0;
