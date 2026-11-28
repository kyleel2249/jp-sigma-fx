// Pure request helper (no React Native imports) so timeout and error handling can be unit-tested.
export const REQUEST_TIMEOUT_MS=20_000;

export class ApiError extends Error{
  constructor(message:string,readonly status:number|null){super(message);this.name='ApiError'}
}

type FetchLike=(url:string,init:{method:string;headers:Record<string,string>;body?:string;signal:AbortSignal})=>Promise<{ok:boolean;status:number;text:()=>Promise<string>}>;

export async function request(base:string,path:string,token:string,method='GET',body?:unknown,fetchImpl:FetchLike=fetch as unknown as FetchLike,timeoutMs=REQUEST_TIMEOUT_MS):Promise<any>{
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const response=await fetchImpl(base+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:controller.signal});
    const raw=await response.text();
    let data:any=null;
    if(raw){try{data=JSON.parse(raw)}catch{/* non-JSON body, e.g. a gateway error page */}}
    if(!response.ok)throw new ApiError(data?.reason??data?.error??('Server error ('+response.status+')'),response.status);
    if(data===null)throw new ApiError('Server returned an unreadable response',response.status);
    return data;
  }catch(e){
    if(e instanceof ApiError)throw e;
    if(controller.signal.aborted)throw new ApiError('Request timed out. Check your connection and try again.',null);
    throw new ApiError(e instanceof Error&&e.message?e.message:'Network request failed',null);
  }finally{clearTimeout(timer)}
}
