import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { ResourceService } from './resources';
import type { Actor } from './security';

const id='00000000-0000-0000-0000-000000000001';
const actor:Actor={id,companyId:id,name:'Owner',email:'owner@example.com',platformAdmin:false,permissions:['branches.read','branches.write','masters.read','masters.write','customers.read','customers.write','transporters.read','transporters.write','vehicles.read','vehicles.write','drivers.read','drivers.write'],allBranches:true,branchIds:[],roleName:'Owner'};
const resources=[['branches','branch'],['masters','masterRecord'],['customers','customer'],['transporters','transporter'],['vehicles','vehicle'],['drivers','driver']] as const;
describe.each(resources)('%s resource', (resource,delegate)=>{
  it('scopes the list to the company',async()=>{let where:any;const db:any={[delegate]:{findMany:async(args:any)=>{where=args.where;return[]},count:async()=>0}};await new ResourceService(db).list(resource,actor,{});expect(where.companyId).toBe(actor.companyId);});
  it('returns 404 for a missing or foreign-company record',async()=>{const db:any={[delegate]:{findFirst:async()=>null}};await expect(new ResourceService(db).get(resource,id,actor)).rejects.toThrow(NotFoundException);});
  it('denies a role without read permission',async()=>{const db:any={};await expect(new ResourceService(db).list(resource,{...actor,permissions:[]},{})).rejects.toThrow(ForbiddenException);});
});
describe('resource validation and conflicts',()=>{
  it('rejects a branch with an invalid PIN',async()=>{await expect(new ResourceService({} as any).create('branches',{code:'DEL',name:'Delhi',address:'Main Road',pinCode:'123'},actor)).rejects.toThrow(BadRequestException);});
  it('rejects a driver without a licence',async()=>{await expect(new ResourceService({} as any).create('drivers',{code:'D1',name:'A',phone:'123',employmentType:'EMPLOYEE'},actor)).rejects.toThrow(BadRequestException);});
  it('returns a conflict for a duplicate vehicle registration',async()=>{const db:any={$transaction:async(fn:any)=>fn({vehicle:{create:async()=>{throw new Prisma.PrismaClientKnownRequestError('duplicate',{code:'P2002',clientVersion:'6.19.3'})}}})};await expect(new ResourceService(db).create('vehicles',{registrationNumber:'MH01AB1234',vehicleType:'Truck',ownershipType:'OWNED'},actor)).rejects.toThrow(ConflictException);});
});
