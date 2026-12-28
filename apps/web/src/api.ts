export async function api(path:string, options:RequestInit={}){
  const response=await fetch('/api'+path,{credentials:'include',...options,headers:{...(options.body instanceof FormData?{}:{'Content-Type':'application/json'}),...(options.headers||{})}});
  const data=await response.json().catch(()=>null);
  if(response.status===401 && typeof window!=='undefined' && !path.startsWith('/auth/')){
    window.dispatchEvent(new CustomEvent('webd3:session-expired',{detail:{path}}));
  }
  if(!response.ok)throw new Error(typeof data?.message==='string'?data.message:Array.isArray(data?.message)?data.message.join(', '):'Request failed');
  return data;
}

const unfinished=new Map<string,string>();
function newKey(){return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')}

/**
 * Sends a write that must happen once. A double click or a retry after a lost response reuses the same Idempotency-Key,
 * and a new key is issued once the server has confirmed, so a later identical payment is still a separate payment.
 */
export async function apiOnce(path:string, options:RequestInit&{body?:string}){
  const request=`${options.method} ${path} ${options.body||''}`;
  const key=unfinished.get(request)||newKey();
  unfinished.set(request,key);
  const result=await api(path,{...options,headers:{...(options.headers||{}),'Idempotency-Key':key}});
  unfinished.delete(request);
  return result;
}
