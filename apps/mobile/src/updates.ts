// Pure update-check logic. The workflow publishes build-info.json next to each APK on the apk-latest branch.
export const BUILD_INFO_URL='https://raw.githubusercontent.com/kyleel2249/jp-sigma-fx/apk-latest/android/app/build-info.json';
export const APK_URL='https://github.com/kyleel2249/jp-sigma-fx/releases/download/latest/jp-sigma-fx.apk';
export interface BuildInfo{commit:string;builtAt:string;sizeBytes:number;sha256:string}
export type UpdateStatus='unknown'|'current'|'available';

export function parseBuildInfo(raw:unknown):BuildInfo|null{
  if(!raw||typeof raw!=='object')return null;
  const r=raw as Record<string,unknown>;
  const ok=typeof r.commit==='string'&&/^[0-9a-f]{7,40}$/.test(r.commit)&&typeof r.builtAt==='string'&&typeof r.sizeBytes==='number'&&typeof r.sha256==='string';
  return ok?{commit:r.commit as string,builtAt:r.builtAt as string,sizeBytes:r.sizeBytes as number,sha256:r.sha256 as string}:null;
}
/** 'unknown' for local/dev builds that do not know their own commit. */
export function updateStatus(current:string|undefined,latest:BuildInfo|null):UpdateStatus{
  if(!current||!latest)return 'unknown';
  const a=current.toLowerCase(),b=latest.commit.toLowerCase();
  return a===b||a.startsWith(b)||b.startsWith(a)?'current':'available';
}
export const shortCommit=(c:string|undefined):string=>c?c.slice(0,7):'dev';
export const formatSize=(bytes:number):string=>(bytes/1_048_576).toFixed(1)+' MB';
