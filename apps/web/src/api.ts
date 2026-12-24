export async function api(path:string, options:RequestInit={}){
  const response=await fetch('/api'+path,{credentials:'include',...options,headers:{...(options.body instanceof FormData?{}:{'Content-Type':'application/json'}),...(options.headers||{})}});
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(typeof data?.message==='string'?data.message:Array.isArray(data?.message)?data.message.join(', '):'Request failed');
  return data;
}
