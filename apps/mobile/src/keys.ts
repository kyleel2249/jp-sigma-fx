export interface KeyStatus{name:string;label:string;group:string;kind:'secret'|'setting';configured:boolean;source:'app'|'cloudflare'|null;hint:string|null;value?:string;options?:string[]}
export interface KeysResponse{ownerAllowed:boolean;encryptionConfigured?:boolean;keys:KeyStatus[]}

/** Groups keys by their group label, preserving the server's order. */
export function groupKeys(keys:KeyStatus[]):Array<{group:string;items:KeyStatus[]}>{
  const out:Array<{group:string;items:KeyStatus[]}>=[];
  for(const k of keys){const g=out.find(x=>x.group===k.group);if(g)g.items.push(k);else out.push({group:k.group,items:[k]})}
  return out;
}
