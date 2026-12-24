import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { AppModule } from './module';

const testUrl=process.env.TEST_DATABASE_URL || '';
const suffix=randomUUID().slice(0,8);
const password='Test-only-password-123!';
let app:INestApplication;
let db:PrismaClient;
let a:ReturnType<typeof request.agent>;
let b:ReturnType<typeof request.agent>;
let companyA='';let companyB='';let branchA='';let branchA2='';let customerA='';let transporterA='';let vehicleA='';let driverA='';let documentA='';

async function cleanupCompany(companyId:string){if(!companyId)return;const customers=await db.customer.findMany({where:{companyId},select:{id:true}});const drivers=await db.driver.findMany({where:{companyId},select:{id:true}});const vehicles=await db.vehicle.findMany({where:{companyId},select:{id:true}});const users=await db.user.findMany({where:{companyId},select:{id:true}});await db.document.deleteMany({where:{companyId}});await db.vehicleDriverAssignment.deleteMany({where:{OR:[{driverId:{in:drivers.map(x=>x.id)}},{vehicleId:{in:vehicles.map(x=>x.id)}}]}});await db.customerContact.deleteMany({where:{customerId:{in:customers.map(x=>x.id)}}});await db.customerAddress.deleteMany({where:{customerId:{in:customers.map(x=>x.id)}}});await db.userBranch.deleteMany({where:{userId:{in:users.map(x=>x.id)}}});await db.session.deleteMany({where:{companyId}});await db.passwordReset.deleteMany({where:{companyId}});await db.auditEvent.deleteMany({where:{companyId}});await db.driver.deleteMany({where:{companyId}});await db.vehicle.deleteMany({where:{companyId}});await db.transporter.deleteMany({where:{companyId}});await db.customer.deleteMany({where:{companyId}});await db.masterRecord.deleteMany({where:{companyId}});await db.branch.deleteMany({where:{companyId}});await db.user.deleteMany({where:{companyId}});await db.role.deleteMany({where:{companyId}});await db.company.delete({where:{id:companyId}});}

describe.sequential('Phase 1 real PostgreSQL API integration',()=>{
  beforeAll(async()=>{
    const parsed=new URL(testUrl);
    if(parsed.hostname!=='127.0.0.1'||parsed.port!=='55432'||parsed.pathname!=='/webd3_transport_test'||process.env.DATABASE_URL!==testUrl)throw new Error('Integration tests require the isolated webd3_transport_test database on 127.0.0.1:55432');
    db=new PrismaClient();
    const module=await Test.createTestingModule({imports:[AppModule]}).compile();
    app=module.createNestApplication();app.use(cookieParser());app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.init();
    a=request.agent(app.getHttpServer());b=request.agent(app.getHttpServer());
  });
  afterAll(async()=>{try{await cleanupCompany(companyA);await cleanupCompany(companyB)}finally{await app?.close();await db?.$disconnect();}});

  it('onboards two independent companies and creates owner sessions',async()=>{
    const onboard=(name:string)=>request(app.getHttpServer()).post('/api/auth/onboard').send({companyName:name,address:'12 Market Road, Pune',phone:'9876500000',companyEmail:`${name.toLowerCase().replaceAll(' ','')}@example.test`,ownerName:'Test Owner',ownerEmail:`owner-${name.toLowerCase().replaceAll(' ','')}@example.test`,password});
    const ra=await onboard('Integration A '+suffix).expect(201);const rb=await onboard('Integration B '+suffix).expect(201);companyA=ra.body.companyId;companyB=rb.body.companyId;expect(companyA).not.toBe(companyB);
    await a.post('/api/auth/login').send({email:`owner-integrationa${suffix}@example.test`,password}).expect(200);
    await b.post('/api/auth/login').send({email:`owner-integrationb${suffix}@example.test`,password}).expect(200);
    expect((await a.get('/api/auth/me').expect(200)).body.companyId).toBe(companyA);
    expect((await b.get('/api/auth/me').expect(200)).body.companyId).toBe(companyB);
  });
  it('creates branches and enforces company and branch scope',async()=>{
    branchA=(await a.post('/api/branches').send({code:'PNQ',name:'Pune',address:'Market Road',pinCode:'411001'}).expect(201)).body.id;
    branchA2=(await a.post('/api/branches').send({code:'MUM',name:'Mumbai',address:'Port Road',pinCode:'400001'}).expect(201)).body.id;
    await b.post('/api/branches').send({code:'PNQ',name:'Pune B',address:'Other Road',pinCode:'411001'}).expect(201);
    await a.post('/api/branches').send({code:'PNQ',name:'Duplicate',address:'A',pinCode:'411001'}).expect(409);
    await b.get('/api/branches/'+branchA).expect(404);
    const roles=(await a.get('/api/roles').expect(200)).body;const dispatcher=roles.find((x:any)=>x.name==='Dispatcher');
    const employeeEmail=`dispatcher-${suffix}@example.test`;
    await a.post('/api/users').send({name:'Test Dispatcher',email:employeeEmail,password,roleId:dispatcher.id,branchIds:[branchA]}).expect(201);
    const staff=request.agent(app.getHttpServer());await staff.post('/api/auth/login').send({email:employeeEmail,password}).expect(200);
    const list=(await staff.get('/api/branches').expect(200)).body.items;expect(list.map((x:any)=>x.id)).toEqual([branchA]);
    await staff.get('/api/branches/'+branchA2).expect(404);
    await staff.post('/api/branches').send({code:'BAD',name:'Blocked',address:'A',pinCode:'411001'}).expect(403);
    await staff.get('/api/platform/companies').expect(403);
  });
  it('manages master data and denies cross-company reads',async()=>{
    const row=(await a.post('/api/masters').send({type:'vehicle_type',code:'TRUCK',name:'Truck'}).expect(201)).body;
    await a.post('/api/masters').send({type:'vehicle_type',code:'TRUCK',name:'Duplicate'}).expect(409);
    await b.get('/api/masters/'+row.id).expect(404);
    const filtered=(await a.get('/api/masters?type=vehicle_type&q=truck&page=1&limit=1').expect(200)).body;expect(filtered.total).toBe(1);
    await a.patch(`/api/masters/${row.id}/status`).send({active:false}).expect(200);
    expect((await a.get('/api/masters?active=false').expect(200)).body.total).toBe(1);
  });
  it('creates, searches, updates and deactivates customers with contacts',async()=>{
    customerA=(await a.post('/api/customers').send({branchId:branchA,code:'C001',legalName:'Sample Manufacturer Pvt Ltd',displayName:'Sample Manufacturer',category:'Manufacturer',contacts:[{name:'Sample Contact',phone:'9876500011'}],addresses:[{type:'BILLING',line1:'Market Street',city:'Pune',state:'Maharashtra',pinCode:'411001'}]}).expect(201)).body.id;
    expect((await a.get('/api/customers/'+customerA).expect(200)).body.contacts).toHaveLength(1);
    await a.patch('/api/customers/'+customerA).send({displayName:'Sample Manufacturing'}).expect(200);
    expect((await a.get('/api/customers?q=Manufacturing').expect(200)).body.total).toBe(1);
    await b.get('/api/customers/'+customerA).expect(404);await b.patch('/api/customers/'+customerA).send({displayName:'Wrong'}).expect(404);
    await a.patch(`/api/customers/${customerA}/status`).send({active:false}).expect(200);
    expect((await a.get('/api/customers/'+customerA).expect(200)).body.contacts).toHaveLength(1);
  });
  it('encrypts transporter payment details and isolates vendors',async()=>{
    transporterA=(await a.post('/api/transporters').send({branchId:branchA,code:'T001',category:'Vehicle owner',legalName:'Sample Fleet Operator',paymentInfo:'Test account 1234'}).expect(201)).body.id;
    const raw=await db.transporter.findUniqueOrThrow({where:{id:transporterA}});expect(raw.paymentInfo).not.toContain('1234');
    expect((await a.get('/api/transporters/'+transporterA).expect(200)).body.paymentInfo).toBe('Test account 1234');
    await b.get('/api/transporters/'+transporterA).expect(404);
  });
  it('prevents duplicate registrations and keeps driver assignment history',async()=>{
    vehicleA=(await a.post('/api/vehicles').send({branchId:branchA,transporterId:transporterA,registrationNumber:'MH12AB1234',vehicleType:'Truck',ownershipType:'HIRED'}).expect(201)).body.id;
    await a.post('/api/vehicles').send({branchId:branchA,registrationNumber:'MH 12 AB 1234',vehicleType:'Truck',ownershipType:'OWNED'}).expect(409);
    await b.get('/api/vehicles/'+vehicleA).expect(404);
    driverA=(await a.post('/api/drivers').send({branchId:branchA,transporterId:transporterA,vehicleId:vehicleA,code:'D001',name:'Sample Driver',phone:'9876500022',employmentType:'TRANSPORTER',licenceNumber:'MH1234567',licenceExpiry:'2027-01-01T00:00:00.000Z'}).expect(201)).body.id;
    expect(await db.vehicleDriverAssignment.count({where:{driverId:driverA,endedAt:null}})).toBe(1);
    await a.patch('/api/drivers/'+driverA).send({vehicleId:null}).expect(200);
    expect(await db.vehicleDriverAssignment.count({where:{driverId:driverA,endedAt:{not:null}}})).toBe(1);
    await b.get('/api/drivers/'+driverA).expect(404);
  });
  it('validates uploads, expiry and cross-company document access',async()=>{
    await a.post('/api/documents').field('kind','vehicle').field('recordId',vehicleA).field('type','RC').attach('file',Buffer.from('not-a-pdf'),'bad.pdf').expect(400);
    const row=(await a.post('/api/documents').field('kind','vehicle').field('recordId',vehicleA).field('type','RC').field('expiryDate',new Date(Date.now()+5*86400000).toISOString()).attach('file',Buffer.from('%PDF-1.4\n1 0 obj\n%%EOF'),'rc.pdf').expect(201)).body;documentA=row.id;
    expect((await a.get('/api/documents/expiring?withinDays=30').expect(200)).body.some((x:any)=>x.id===documentA)).toBe(true);
    await b.get('/api/documents/'+documentA).expect(404);
    await b.post('/api/documents').field('kind','vehicle').field('recordId',vehicleA).field('type','RC').attach('file',Buffer.from('%PDF-1.4'),'rc.pdf').expect(404);
  });
  it('revokes sessions on logout and password reset',async()=>{
    await a.post('/api/auth/logout').expect(200);await a.get('/api/auth/me').expect(401);
    const email=`owner-integrationa${suffix}@example.test`;const forgot=(await request(app.getHttpServer()).post('/api/auth/forgot-password').send({email}).expect(200)).body;expect(forgot.developmentResetToken).toBeTruthy();
    await request(app.getHttpServer()).post('/api/auth/reset-password').send({token:forgot.developmentResetToken,password:'Replacement-password-123!'}).expect(200);
    await request(app.getHttpServer()).post('/api/auth/reset-password').send({token:forgot.developmentResetToken,password:'Replacement-password-123!'}).expect(400);
    await a.post('/api/auth/login').send({email,password:'Replacement-password-123!'}).expect(200);
  });
});
