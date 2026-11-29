// Pure SVG path builders (no React Native imports) so the geometry is unit-tested.
const n=(v:number)=>(Math.round(v*10)/10).toString();

/** Polyline through the non-null points; a null starts a new sub-path. */
export function seriesPath(values:Array<number|null>,xAt:(i:number)=>number,yAt:(v:number)=>number):string{
  let d='',pen=false;
  values.forEach((v,i)=>{
    if(v==null||!Number.isFinite(v)){pen=false;return}
    d+=(pen?'L':'M')+n(xAt(i))+' '+n(yAt(v));pen=true;
  });
  return d;
}
/** Filled polygons between two series, one per contiguous run where both exist. */
export function bandPath(upper:Array<number|null>,lower:Array<number|null>,xAt:(i:number)=>number,yAt:(v:number)=>number):string{
  let d='',run:number[]=[];
  const flush=()=>{
    if(run.length>1){
      d+='M'+run.map((i,k)=>(k?'L':'')+n(xAt(i))+' '+n(yAt(upper[i]!))).join('')
        +run.slice().reverse().map(i=>'L'+n(xAt(i))+' '+n(yAt(lower[i]!))).join('')+'Z';
    }
    run=[];
  };
  for(let i=0;i<upper.length;i++){if(upper[i]!=null&&lower[i]!=null)run.push(i);else flush()}
  flush();
  return d;
}
export function rectsPath(rects:Array<{x:number;y:number;w:number;h:number}>):string{
  return rects.map(r=>'M'+n(r.x)+' '+n(r.y)+'h'+n(r.w)+'v'+n(r.h)+'h'+n(-r.w)+'Z').join('');
}
/** Line + closing area path for a small trend chart. Returns empty strings for fewer than 2 points. */
export function sparkPaths(values:number[],w:number,h:number,pad=3):{line:string;area:string;min:number;max:number}{
  if(values.length<2||w<=0||h<=0)return{line:'',area:'',min:0,max:0};
  let lo=Math.min(...values),hi=Math.max(...values);
  if(hi===lo){hi+=1;lo-=1}
  const x=(i:number)=>pad+(i/(values.length-1))*(w-2*pad),y=(v:number)=>h-pad-((v-lo)/(hi-lo))*(h-2*pad);
  const line=values.map((v,i)=>(i?'L':'M')+n(x(i))+' '+n(y(v))).join('');
  return{line,area:line+'L'+n(x(values.length-1))+' '+n(h)+'L'+n(x(0))+' '+n(h)+'Z',min:lo,max:hi};
}
