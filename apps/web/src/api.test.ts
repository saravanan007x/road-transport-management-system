import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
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
});
