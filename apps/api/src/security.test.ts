import { describe, expect, it } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { branchWhere, requireBranch, requirePermission, Actor } from './security';
import { expiryCutoff } from './documents';
import { ResourceService } from './resources';

const actor: Actor={id:'u1',companyId:'company-a',name:'Test',email:'a@example.com',platformAdmin:false,permissions:['customers.read','customers.write','vehicles.read'],allBranches:false,branchIds:['branch-a']};
describe('tenant and branch authorization',()=>{
  it('denies permissions absent from a role',()=>expect(()=>requirePermission(actor,'vehicles.write')).toThrow(ForbiddenException));
  it('restricts branch-limited users',()=>{expect(branchWhere(actor)).toEqual({branchId:{in:['branch-a']}});expect(()=>requireBranch(actor,'branch-b')).toThrow(NotFoundException);expect(()=>requireBranch(actor,'branch-a')).not.toThrow();});
  it('puts company and branch in list queries',async()=>{
    let passed:any;
    const db:any={customer:{findMany:async({where}:any)=>{passed=where;return[]},count:async()=>0}};
    const service=new ResourceService(db);
    await service.list('customers',actor,{q:'abc',page:'1'});
    expect(passed.companyId).toBe('company-a');expect(passed.branchId).toEqual({in:['branch-a']});expect(passed.OR[0].code.contains).toBe('abc');
  });
  it('hides records from another company or branch',async()=>{
    const db:any={customer:{findFirst:async()=>null}};
    await expect(new ResourceService(db).get('customers','00000000-0000-0000-0000-000000000001',actor)).rejects.toThrow(NotFoundException);
    db.customer.findFirst=async()=>({id:'x',companyId:'company-a',branchId:'branch-b'});
    await expect(new ResourceService(db).get('customers','00000000-0000-0000-0000-000000000001',actor)).rejects.toThrow(NotFoundException);
  });
});
describe('document expiry',()=>{it('calculates a configured day window',()=>expect(expiryCutoff(30,new Date('2026-01-01T00:00:00Z')).toISOString()).toBe('2026-01-31T00:00:00.000Z'));});
