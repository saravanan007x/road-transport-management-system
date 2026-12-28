import { describe,expect,it,vi } from 'vitest';
import { UnauthorizedException, BadRequestException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { AuthService } from './auth';
import { hashToken } from './security';

const throttle={$queryRaw:async()=>[{attempts:1,retryAfter:900}],$executeRaw:async()=>0};
describe('authentication service',()=>{
  it('rejects an invalid password without creating a session',async()=>{const db:any={...throttle,user:{findUnique:vi.fn().mockResolvedValue({id:'u',active:true,passwordHash:await bcrypt.hash('correct-password',4),company:{active:true}})},session:{create:vi.fn()}};await expect(new AuthService(db,{sendPasswordReset:async()=>false} as any).login({email:'u@example.com',password:'wrong'} as any,{} as any,{} as any)).rejects.toThrow(UnauthorizedException);expect(db.session.create).not.toHaveBeenCalled();});
  it('creates a hashed server-side session token and secure cookie',async()=>{const db:any={...throttle,user:{findUnique:vi.fn().mockResolvedValue({id:'u',companyId:'c',active:true,passwordHash:await bcrypt.hash('correct-password',4),company:{active:true}})},session:{create:vi.fn().mockResolvedValue({})}};const cookie=vi.fn();await new AuthService(db,{sendPasswordReset:async()=>false} as any).login({email:'U@EXAMPLE.COM',password:'correct-password'} as any,{ip:'127.0.0.1',headers:{}} as any,{cookie} as any);const args=db.session.create.mock.calls[0][0].data;expect(args.tokenHash).toMatch(/^[a-f0-9]{64}$/);expect(cookie).toHaveBeenCalledWith('sid',expect.any(String),expect.objectContaining({httpOnly:true,sameSite:'lax'}));expect(db.user.findUnique).toHaveBeenCalledWith({where:{email:'u@example.com'},include:{company:true}});});
  it('rejects expired reset tokens',async()=>{const db:any={passwordReset:{findUnique:vi.fn().mockResolvedValue({userId:'u',expiresAt:new Date(0),usedAt:null})}};await expect(new AuthService(db,{sendPasswordReset:async()=>false} as any).reset({token:'abc',password:'new-password-123'} as any)).rejects.toThrow(BadRequestException);expect(db.passwordReset.findUnique).toHaveBeenCalledWith({where:{tokenHash:hashToken('abc')}});});
  it('does not reveal whether an unknown account exists',async()=>{const db:any={user:{findUnique:vi.fn().mockResolvedValue(null)}};await expect(new AuthService(db,{sendPasswordReset:async()=>false} as any).forgot({email:'none@example.com'} as any)).resolves.toEqual({ok:true});});
});
