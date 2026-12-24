import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { actorFromRequest, branchWhere, checkUuid, PERMISSIONS, requireBranch, requirePermission, Actor } from './security';
import { encrypt, decrypt } from './crypto';

const text = (n = 160) => z.string().trim().min(1).max(n);
const optional = (n = 160) => z.string().trim().max(n).nullish();
const date = z.string().datetime({ offset: true }).nullish();
const money = z.union([z.string().regex(/^\d{1,14}(\.\d{1,2})?$/),z.number().nonnegative()]).nullish();
const object = z.record(z.string(), z.unknown()).optional();
const schemas = {
  branches: z.object({ code: text(30), name: text(), address: text(500), city: optional(), state: optional(), pinCode: z.string().regex(/^\d{6}$/), phone: optional(30), email: z.string().email().nullish(), managerId: z.string().uuid().nullish(), settings: object }),
  masters: z.object({ type: z.enum(['vehicle_type','body_type','ownership_type','fuel_type','goods_category','packaging_type','weight_unit','volume_unit','city','state','pickup_location','delivery_location','route','payment_method','payment_terms','expense_category','freight_charge_category','document_type','tax_profile','numbering_sequence']), code: text(40), name: text(), metadata: object }),
  customers: z.object({ branchId: z.string().uuid().nullish(), code: text(40), legalName: text(), displayName: text(), category: text(60), gstin: optional(20), taxInfo: optional(200), phone: optional(30), email: z.string().email().nullish(), creditLimit: money, creditDays: z.number().int().min(0).max(3650).nullish(), paymentTerms: optional(200), notes: optional(2000), contacts: z.array(z.object({ name: text(), phone: optional(30), email: z.string().email().nullish(), designation: optional() })).max(30).optional(), addresses: z.array(z.object({ type: z.enum(['BILLING','PICKUP','DELIVERY','OTHER']), line1: text(300), line2: optional(300), city: text(), state: text(), pinCode: z.string().regex(/^\d{6}$/) })).max(30).optional() }),
  transporters: z.object({ branchId: z.string().uuid().nullish(), code: text(40), category: text(60), legalName: text(), phone: optional(30), email: z.string().email().nullish(), address: optional(500), gstin: optional(20), pan: optional(20), paymentInfo: optional(500), coverage: z.array(text(80)).max(100).optional(), vehicleCategories: z.array(text(80)).max(100).optional(), paymentTerms: optional(200) }),
  vehicles: z.object({ branchId: z.string().uuid().nullish(), transporterId: z.string().uuid().nullish(), registrationNumber: text(20), vehicleType: text(80), manufacturer: optional(100), model: optional(100), manufacturingYear: z.number().int().min(1950).max(2100).nullish(), bodyType: optional(80), loadCapacity: money, dimensions: optional(100), fuelType: optional(80), odometer: z.number().int().min(0).nullish(), ownershipType: z.enum(['OWNED','HIRED','LEASED']), status: z.enum(['AVAILABLE','RESERVED','ON_TRIP','UNDER_MAINTENANCE','INACTIVE']).optional() }),
  drivers: z.object({ branchId: z.string().uuid().nullish(), transporterId: z.string().uuid().nullish(), vehicleId: z.string().uuid().nullish(), code: text(40), name: text(), phone: text(30), address: optional(500), emergencyContact: optional(100), employmentType: z.enum(['EMPLOYEE','CONTRACT','TRANSPORTER']), licenceNumber: text(40), licenceCategories: z.array(text(30)).max(20).optional(), licenceExpiry: date, joiningDate: date, status: z.enum(['AVAILABLE','ASSIGNED','ON_TRIP','INACTIVE']).optional() })
};
type Resource = keyof typeof schemas;
const resourceNames = Object.keys(schemas);
const searchable: Record<Resource,string[]> = { branches:['code','name','city'], masters:['code','name'], customers:['code','legalName','displayName'], transporters:['code','legalName'], vehicles:['registrationNumber','manufacturer','model'], drivers:['code','name','licenceNumber'] };
function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, partial = false): z.infer<T> {
  const result = (partial ? (schema as unknown as z.ZodObject<any>).partial() : schema).safeParse(value);
  if (!result.success) throw new BadRequestException(result.error.flatten());
  return result.data as z.infer<T>;
}
function prismaError(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('Code or identifier already exists in this company');
  throw error;
}

@Injectable()
export class ResourceService {
  constructor(@Inject(Db) private db: Db) {}
  private delegate(resource: Resource): any { return (this.db as any)[resource === 'branches' ? 'branch' : resource === 'masters' ? 'masterRecord' : resource === 'customers' ? 'customer' : resource === 'transporters' ? 'transporter' : resource === 'vehicles' ? 'vehicle' : 'driver']; }
  private resource(value: string): Resource { if (!resourceNames.includes(value)) throw new NotFoundException(); return value as Resource; }
  private async validateLinks(resource: Resource, actor: Actor, data: any) {
    if ('branchId' in data && data.branchId) {
      const branch = await this.db.branch.findFirst({ where: { id: data.branchId, companyId: actor.companyId, active: true } });
      if (!branch) throw new BadRequestException('Invalid branch');
      requireBranch(actor, branch.id);
    }
    if (resource === 'branches' && data.managerId) {
      const user = await this.db.user.findFirst({ where: { id: data.managerId, companyId: actor.companyId, active: true } });
      if (!user) throw new BadRequestException('Invalid manager');
    }
    if ('transporterId' in data && data.transporterId) {
      const vendor = await this.db.transporter.findFirst({ where: { id: data.transporterId, companyId: actor.companyId, active: true } });
      if (!vendor) throw new BadRequestException('Invalid transporter');
      requireBranch(actor, vendor.branchId);
    }
    if ('vehicleId' in data && data.vehicleId) {
      const vehicle = await this.db.vehicle.findFirst({ where: { id: data.vehicleId, companyId: actor.companyId, active: true } });
      if (!vehicle) throw new BadRequestException('Invalid vehicle');
      requireBranch(actor, vehicle.branchId);
    }
  }
  async list(name: string, actor: Actor, query: Record<string,string>) {
    const resource = this.resource(name);
    requirePermission(actor, `${resource}.read`);
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const q = (query.q || '').trim().slice(0, 100);
    const where: any = { companyId: actor.companyId, ...(resource === 'masters' ? {} : resource === 'branches' ? (actor.allBranches ? {} : { id: { in: actor.branchIds } }) : branchWhere(actor)) };
    if (query.active === 'true' || query.active === 'false') where.active = query.active === 'true';
    if (query.branchId && resource !== 'masters' && resource !== 'branches') { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (resource === 'masters' && query.type) where.type = query.type;
    if (resource === 'vehicles' && query.status) where.status = query.status;
    if (resource === 'drivers' && query.status) where.status = query.status;
    if (q) where.OR = searchable[resource].map(field => ({ [field]: { contains: q, mode: 'insensitive' } }));
    const delegate = this.delegate(resource);
    const [items,total] = await Promise.all([delegate.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),delegate.count({ where })]);
    return { items: items.map((v: any) => this.redact(resource, actor, v)), page, limit, total };
  }
  private redact(resource: Resource, actor: Actor, item: any) {
    if (resource === 'transporters') {
      if (!actor.permissions.includes('transporters.payment')) { const { paymentInfo: _paymentInfo, pan: _pan, ...rest } = item; return rest; }
      return { ...item, paymentInfo: item.paymentInfo ? decrypt(item.paymentInfo) : null };
    }
    return item;
  }
  async get(name: string, id: string, actor: Actor) {
    const resource = this.resource(name); checkUuid(id); requirePermission(actor, `${resource}.read`);
    const record = await this.delegate(resource).findFirst({ where: { id, companyId: actor.companyId }, ...(resource === 'customers' ? { include: { contacts: true, addresses: true } } : {}) });
    if (!record) throw new NotFoundException();
    if (resource === 'branches') { if (!actor.allBranches && !actor.branchIds.includes(id)) throw new NotFoundException(); }
    else if (resource !== 'masters') requireBranch(actor, record.branchId);
    return this.redact(resource, actor, record);
  }
  async create(name: string, body: unknown, actor: Actor) {
    const resource = this.resource(name); requirePermission(actor, `${resource}.write`);
    if (resource === 'branches' && !actor.allBranches) throw new ForbiddenException();
    const data: any = parse(schemas[resource], body);
    if (resource === 'transporters' && data.paymentInfo && !actor.permissions.includes('transporters.payment')) throw new ForbiddenException();
    if (resource === 'transporters' && data.paymentInfo) data.paymentInfo = encrypt(data.paymentInfo);
    await this.validateLinks(resource, actor, data);
    if (resource !== 'masters' && resource !== 'branches' && !actor.allBranches && !data.branchId) throw new BadRequestException('Branch is required');
    if (resource === 'vehicles') data.registrationNumber = data.registrationNumber.toUpperCase().replace(/\s+/g,'');
    if (resource === 'drivers') data.licenceNumber = data.licenceNumber.toUpperCase().replace(/\s+/g,'');
    if (resource === 'customers') { if (data.contacts) data.contacts = { create: data.contacts }; if (data.addresses) data.addresses = { create: data.addresses }; }
    if (resource === 'transporters') { data.coverage ||= []; data.vehicleCategories ||= []; }
    if (resource === 'drivers') data.licenceCategories ||= [];
    if (data.licenceExpiry) data.licenceExpiry = new Date(data.licenceExpiry);
    if (data.joiningDate) data.joiningDate = new Date(data.joiningDate);
    try {
      return await this.db.$transaction(async tx => {
        const delegate: any = (tx as any)[resource === 'branches' ? 'branch' : resource === 'masters' ? 'masterRecord' : resource === 'customers' ? 'customer' : resource === 'transporters' ? 'transporter' : resource === 'vehicles' ? 'vehicle' : 'driver'];
        const row = await delegate.create({ data: { ...data, companyId: actor.companyId } });
        await tx.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: resource, entityId: row.id, action: 'CREATE' } });
        if (resource === 'drivers' && data.vehicleId) await tx.vehicleDriverAssignment.create({ data: { driverId: row.id, vehicleId: data.vehicleId } });
        return this.redact(resource, actor, row);
      });
    } catch (e) { prismaError(e); }
  }
  async update(name: string, id: string, body: unknown, actor: Actor) {
    const resource = this.resource(name); requirePermission(actor, `${resource}.write`);
    const prior: any = await this.get(name, id, actor);
    if (resource === 'branches' && !actor.allBranches) throw new ForbiddenException();
    const data: any = parse(schemas[resource], body, true);
    if (resource === 'transporters' && data.paymentInfo !== undefined && !actor.permissions.includes('transporters.payment')) throw new ForbiddenException();
    if (resource === 'transporters' && data.paymentInfo) data.paymentInfo = encrypt(data.paymentInfo);
    await this.validateLinks(resource, actor, data);
    if (resource !== 'masters' && resource !== 'branches' && !actor.allBranches && data.branchId === null) throw new BadRequestException('Branch is required');
    if (resource === 'vehicles' && data.registrationNumber) data.registrationNumber = data.registrationNumber.toUpperCase().replace(/\s+/g,'');
    if (resource === 'drivers' && data.licenceNumber) data.licenceNumber = data.licenceNumber.toUpperCase().replace(/\s+/g,'');
    if (resource === 'customers') {
      if (data.contacts) data.contacts = { deleteMany: {}, create: data.contacts };
      if (data.addresses) data.addresses = { deleteMany: {}, create: data.addresses };
    }
    if (data.licenceExpiry) data.licenceExpiry = new Date(data.licenceExpiry);
    if (data.joiningDate) data.joiningDate = new Date(data.joiningDate);
    try {
      return await this.db.$transaction(async tx => {
        const delegate: any = (tx as any)[resource === 'branches' ? 'branch' : resource === 'masters' ? 'masterRecord' : resource === 'customers' ? 'customer' : resource === 'transporters' ? 'transporter' : resource === 'vehicles' ? 'vehicle' : 'driver'];
        const row = await delegate.update({ where: { id }, data });
        if (resource === 'drivers' && data.vehicleId !== undefined && prior.vehicleId !== data.vehicleId) {
          await tx.vehicleDriverAssignment.updateMany({ where: { driverId: id, endedAt: null }, data: { endedAt: new Date() } });
          if (data.vehicleId) await tx.vehicleDriverAssignment.create({ data: { driverId: id, vehicleId: data.vehicleId } });
        }
        await tx.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: resource, entityId: id, action: 'UPDATE' } });
        return this.redact(resource, actor, row);
      });
    } catch (e) { prismaError(e); }
  }
  async status(name: string, id: string, active: boolean, actor: Actor) {
    const resource = this.resource(name); requirePermission(actor, `${resource}.write`); await this.get(name,id,actor);
    if (resource === 'branches' && !actor.allBranches) throw new ForbiddenException();
    const row = await this.delegate(resource).update({ where: { id }, data: { active } });
    await this.db.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: resource, entityId: id, action: active ? 'ACTIVATE' : 'DEACTIVATE' } });
    return this.redact(resource, actor, row);
  }
}

@Controller('api')
export class ResourceController {
  constructor(@Inject(ResourceService) private service: ResourceService, @Inject(Db) private db: Db) {}
  @Get('company') async company(@Req() req: Request) { const a = await actorFromRequest(this.db,req); requirePermission(a,'company.read'); return this.db.company.findUnique({ where: { id: a.companyId } }); }
  @Patch('company') async updateCompany(@Req() req: Request, @Body() body: unknown) { const a = await actorFromRequest(this.db,req); requirePermission(a,'company.write'); const data = parse(z.object({ name: text(), address: text(500), phone: text(30), email: z.string().email(), gstin: optional(20), financialYearStart: z.number().int().min(1).max(12), currency: text(3), timezone: text(80), preferences: object }),body,true); const row = await this.db.company.update({ where: { id: a.companyId }, data: data as Prisma.CompanyUpdateInput }); await this.db.auditEvent.create({ data: { companyId:a.companyId,actorId:a.id,entity:'company',entityId:a.companyId,action:'UPDATE' } }); return row; }
  @Get('users') async users(@Req() req: Request) { const a=await actorFromRequest(this.db,req); requirePermission(a,'users.read'); return this.db.user.findMany({where:{companyId:a.companyId,...(a.roleName==='Viewer'?{id:a.id}:{})},select:{id:true,name:true,email:true,active:true,roleId:true,branches:{select:{branchId:true}},createdAt:true}}); }
  @Post('users') async createUser(@Req() req: Request,@Body() body: unknown) { const a=await actorFromRequest(this.db,req); requirePermission(a,'users.write'); const d=parse(z.object({name:text(),email:z.string().email(),password:z.string().min(12),roleId:z.string().uuid(),branchIds:z.array(z.string().uuid()).default([])}),body); const role=await this.db.role.findFirst({where:{id:d.roleId,companyId:a.companyId}}); if(!role) throw new BadRequestException('Invalid role'); if(role.name==='Owner' && a.roleName!=='Owner') throw new ForbiddenException(); for(const id of d.branchIds){ if(!await this.db.branch.findFirst({where:{id,companyId:a.companyId}})) throw new BadRequestException('Invalid branch'); } try { return await this.db.$transaction(async tx=>{ const row=await tx.user.create({data:{companyId:a.companyId,name:d.name,email:d.email.toLowerCase(),passwordHash:await bcrypt.hash(d.password,12),roleId:d.roleId,branches:{create:d.branchIds.map(branchId=>({branchId}))}},select:{id:true,name:true,email:true,active:true,roleId:true}}); await tx.auditEvent.create({data:{companyId:a.companyId,actorId:a.id,entity:'users',entityId:row.id,action:'CREATE'}}); return row;}); } catch(e){prismaError(e);} }
  @Patch('users/:id') async updateUser(@Req() req: Request,@Param('id') id:string,@Body() body:unknown) {const a=await actorFromRequest(this.db,req); requirePermission(a,'users.write');checkUuid(id);const prior=await this.db.user.findFirst({where:{id,companyId:a.companyId},include:{role:true}});if(!prior)throw new NotFoundException();if(prior.role?.name==='Owner' && a.roleName!=='Owner')throw new ForbiddenException();const d=parse(z.object({name:text(),roleId:z.string().uuid(),active:z.boolean(),branchIds:z.array(z.string().uuid())}),body,true);if(d.roleId){const role=await this.db.role.findFirst({where:{id:d.roleId,companyId:a.companyId}});if(!role)throw new BadRequestException('Invalid role');if(role.name==='Owner'&&a.roleName!=='Owner')throw new ForbiddenException();}if(d.branchIds)for(const branchId of d.branchIds){if(!await this.db.branch.findFirst({where:{id:branchId,companyId:a.companyId}}))throw new BadRequestException('Invalid branch');}if(id===a.id&&d.active===false)throw new BadRequestException('Cannot deactivate your own account');const {branchIds,...fields}=d;const privilegesChanged=d.active===false||(d.roleId!==undefined&&d.roleId!==prior.roleId)||branchIds!==undefined;return this.db.$transaction(async tx=>{const row=await tx.user.update({where:{id},data:fields,select:{id:true,name:true,email:true,active:true,roleId:true}});if(branchIds){await tx.userBranch.deleteMany({where:{userId:id}});await tx.userBranch.createMany({data:branchIds.map(branchId=>({userId:id,branchId}))});}if(privilegesChanged&&id!==a.id)await tx.session.updateMany({where:{userId:id,revokedAt:null},data:{revokedAt:new Date()}});await tx.auditEvent.create({data:{companyId:a.companyId,actorId:a.id,entity:'users',entityId:id,action:'UPDATE',detail:{privilegesChanged}}});return row;});}
  @Get('roles') async roles(@Req() req:Request){const a=await actorFromRequest(this.db,req);requirePermission(a,'roles.read');return this.db.role.findMany({where:{companyId:a.companyId}});}
  @Post('roles') async createRole(@Req() req:Request,@Body() body:unknown){const a=await actorFromRequest(this.db,req);requirePermission(a,'roles.write');const d=parse(z.object({name:text(80),permissions:z.array(z.enum(PERMISSIONS)).default([])}),body);if(a.roleName!=='Owner'&&d.permissions.some(p=>!a.permissions.includes(p)))throw new ForbiddenException('Cannot grant permissions you do not hold');try{return await this.db.$transaction(async tx=>{const row=await tx.role.create({data:{companyId:a.companyId,...d}});await tx.auditEvent.create({data:{companyId:a.companyId,actorId:a.id,entity:'roles',entityId:row.id,action:'CREATE'}});return row;});}catch(e){prismaError(e);}}
  @Patch('roles/:id') async updateRole(@Req() req:Request,@Param('id') id:string,@Body() body:unknown){const a=await actorFromRequest(this.db,req);requirePermission(a,'roles.write');checkUuid(id);const role=await this.db.role.findFirst({where:{id,companyId:a.companyId}});if(!role)throw new NotFoundException();if(role.system)throw new ForbiddenException('System roles cannot be edited');const d=parse(z.object({name:text(80),permissions:z.array(z.enum(PERMISSIONS))}),body,true);if(a.roleName!=='Owner'&&d.permissions?.some(p=>!a.permissions.includes(p)))throw new ForbiddenException('Cannot grant permissions you do not hold');return this.db.$transaction(async tx=>{const row=await tx.role.update({where:{id},data:d});if(d.permissions){const affectedUsers=await tx.user.findMany({where:{roleId:id,companyId:a.companyId},select:{id:true}});if(affectedUsers.length)await tx.session.updateMany({where:{userId:{in:affectedUsers.map(u=>u.id)},revokedAt:null},data:{revokedAt:new Date()}});}await tx.auditEvent.create({data:{companyId:a.companyId,actorId:a.id,entity:'roles',entityId:id,action:'UPDATE'}});return row;});}
  @Get('audit') async audit(@Req() req:Request,@Query('page') p?:string){const a=await actorFromRequest(this.db,req);requirePermission(a,'audit.read');return this.db.auditEvent.findMany({where:{companyId:a.companyId},orderBy:{createdAt:'desc'},skip:(Math.max(1,Number(p)||1)-1)*50,take:50});}
  @Get('platform/companies') async platformCompanies(@Req() req:Request){const a=await actorFromRequest(this.db,req);if(!a.platformAdmin)throw new ForbiddenException();return this.db.company.findMany({select:{id:true,name:true,email:true,active:true,createdAt:true},orderBy:{createdAt:'desc'}});}
  @Patch('platform/companies/:id') async platformCompany(@Req() req:Request,@Param('id') id:string,@Body() body:unknown){const a=await actorFromRequest(this.db,req);if(!a.platformAdmin)throw new ForbiddenException();checkUuid(id);const d=parse(z.object({active:z.boolean()}),body);return this.db.company.update({where:{id},data:d,select:{id:true,name:true,active:true}});}
  @Get(':resource') async list(@Param('resource') resource:string,@Req() req:Request,@Query() query:Record<string,string>){return this.service.list(resource,await actorFromRequest(this.db,req),query);}
  @Post(':resource') async create(@Param('resource') resource:string,@Req() req:Request,@Body() body:unknown){return this.service.create(resource,body,await actorFromRequest(this.db,req));}
  @Get(':resource/:id') async get(@Param('resource') resource:string,@Param('id') id:string,@Req() req:Request){return this.service.get(resource,id,await actorFromRequest(this.db,req));}
  @Patch(':resource/:id') async update(@Param('resource') resource:string,@Param('id') id:string,@Req() req:Request,@Body() body:unknown){return this.service.update(resource,id,body,await actorFromRequest(this.db,req));}
  @Patch(':resource/:id/status') async status(@Param('resource') resource:string,@Param('id') id:string,@Req() req:Request,@Body() body:unknown){const d=parse(z.object({active:z.boolean()}),body);return this.service.status(resource,id,d.active,await actorFromRequest(this.db,req));}
}
