import AsyncStorage from '@react-native-async-storage/async-storage';
import {parseCache,touchIndex,wrapCache,type CacheEntry} from './cache';

const INDEX_KEY='cache:index';
export async function readCache<T>(key:string,accept:(d:unknown)=>d is T):Promise<CacheEntry<T>|null>{
  try{return parseCache(await AsyncStorage.getItem(key),accept)}catch{return null}
}
/** Best-effort write; failures are ignored because the cache is only an offline convenience. */
export async function writeCache<T>(key:string,data:T):Promise<void>{
  try{
    await AsyncStorage.setItem(key,JSON.stringify(wrapCache(data)));
    const raw=await AsyncStorage.getItem(INDEX_KEY);
    const {index,evict}=touchIndex(raw?JSON.parse(raw) as string[]:[],key);
    await AsyncStorage.setItem(INDEX_KEY,JSON.stringify(index));
    if(evict.length)await AsyncStorage.multiRemove(evict);
  }catch{/* ignore */}
}
/** Called on sign-out so account data does not linger on the device. */
export async function clearCache():Promise<void>{
  try{
    const raw=await AsyncStorage.getItem(INDEX_KEY);
    const keys=raw?JSON.parse(raw) as string[]:[];
    await AsyncStorage.multiRemove([...keys,INDEX_KEY]);
  }catch{/* ignore */}
}
