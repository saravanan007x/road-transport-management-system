import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, apiOnce } from './api';
afterEach(()=>vi.restoreAllMocks());
describe('API client',()=>{
  it('includes the session cookie on requests',async()=>{
    const fetchMock=vi.spyOn(globalThis,'fetch').mockResolvedValue({ok:true,json:async()=>({items:[]})} as Response);
    await api('/customers');
    expect(fetchMock).toHaveBeenCalledWith('/api/customers',expect.objectContaining({credentials:'include'}));
  });
  it('surfaces server validation errors',async()=>{
    vi.spyOn(globalThis,'fetch').mockResolvedValue({ok:false,json:async()=>({message:'Invalid branch'})} as Response);
    await expect(api('/customers')).rejects.toThrow('Invalid branch');
  });
  it('reuses one key until the server confirms, then issues a new one',async()=>{
    const ok={ok:true,json:async()=>({id:'1'})} as Response;
    const fetchMock=vi.spyOn(globalThis,'fetch').mockRejectedValueOnce(new Error('network')).mockResolvedValue(ok);
    const pay=()=>apiOnce('/payments',{method:'POST',body:'{"amount":"10"}'});
    const key=(i:number)=>(fetchMock.mock.calls[i][1]!.headers as Record<string,string>)['Idempotency-Key'];
    await expect(pay()).rejects.toThrow('network');
    await Promise.all([pay(),pay()]);
    await pay();
    expect(key(0)).toMatch(/^[a-f0-9]{32}$/);
    expect([key(1),key(2)]).toEqual([key(0),key(0)]);
    expect(key(3)).not.toBe(key(0));
  });
});
