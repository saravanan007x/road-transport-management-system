import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { createInterface } from 'readline/promises';
import { stdin as input, stdout as output } from 'process';

async function main(){const db=new PrismaClient();const rl=createInterface({input,output});try{const email=(await rl.question('Super Admin email: ')).trim().toLowerCase();const name=(await rl.question('Name: ')).trim();const password=await rl.question('One-time password (12+ characters): ');if(!/^\S+@\S+\.\S+$/.test(email)||!name||password.length<12)throw new Error('Invalid email, name or password');if(await db.user.findUnique({where:{email}}))throw new Error('Email already exists');await db.user.create({data:{email,name,passwordHash:await bcrypt.hash(password,12),platformAdmin:true}});output.write('Super Admin created.\n');}finally{rl.close();await db.$disconnect();}}main().catch(e=>{console.error(e.message);process.exitCode=1;});
