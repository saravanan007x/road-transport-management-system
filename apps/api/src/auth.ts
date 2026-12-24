import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Injectable, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { Db } from './db';
import { actorFromRequest, defaults, hashToken, newToken } from './security';
import { MailService } from './mail';

class OnboardDto { @IsString() @IsNotEmpty() companyName!: string; @IsString() @IsNotEmpty() address!: string; @IsString() @IsNotEmpty() phone!: string; @IsEmail() companyEmail!: string; @IsOptional() @IsString() gstin?: string; @IsString() @IsNotEmpty() ownerName!: string; @IsEmail() ownerEmail!: string; @IsString() @MinLength(12) password!: string; }
class LoginDto { @IsEmail() email!: string; @IsString() password!: string; }
class ForgotDto { @IsEmail() email!: string; }
class ResetDto { @IsString() token!: string; @IsString() @MinLength(12) password!: string; }

@Injectable()
export class AuthService {
  constructor(@Inject(Db) private db: Db, @Inject(MailService) private mail: MailService) {}
  async onboard(dto: OnboardDto) {
    const email = dto.ownerEmail.trim().toLowerCase();
    if (await this.db.user.findUnique({ where: { email } })) throw new BadRequestException('Email is already in use');
    const passwordHash = await bcrypt.hash(dto.password, 12);
    return this.db.$transaction(async tx => {
      const company = await tx.company.create({ data: { name: dto.companyName.trim(), address: dto.address.trim(), phone: dto.phone.trim(), email: dto.companyEmail.trim().toLowerCase(), gstin: dto.gstin || null } });
      const roles = await Promise.all(Object.entries(defaults).map(([name, permissions]) => tx.role.create({ data: { companyId: company.id, name, permissions, system: true } })));
      const owner = await tx.user.create({ data: { companyId: company.id, name: dto.ownerName.trim(), email, passwordHash, roleId: roles.find(x => x.name === 'Owner')!.id } });
      await tx.auditEvent.create({ data: { companyId: company.id, actorId: owner.id, action: 'CREATE', entity: 'company', entityId: company.id } });
      return { companyId: company.id, userId: owner.id };
    });
  }
  async login(dto: LoginDto, req: Request, res: Response) {
    const user = await this.db.user.findUnique({ where: { email: dto.email.trim().toLowerCase() }, include: { company: true } });
    if (!user || !user.active || (user.company && !user.company.active) || !(await bcrypt.compare(dto.password, user.passwordHash))) throw new UnauthorizedException('Invalid credentials');
    const token = newToken();
    await this.db.session.create({ data: { userId: user.id, companyId: user.companyId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 7 * 86400000), ip: req.ip, userAgent: req.headers['user-agent']?.slice(0, 255) } });
    res.cookie('sid', token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 7 * 86400000 });
    return { ok: true };
  }
  async logout(req: Request, res: Response) {
    const token = req.cookies?.sid;
    if (token) await this.db.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { revokedAt: new Date() } });
    res.clearCookie('sid', { path: '/' });
    return { ok: true };
  }
  async forgot(dto: ForgotDto) {
    const user = await this.db.user.findUnique({ where: { email: dto.email.trim().toLowerCase() } });
    if (user?.active) {
      const token = newToken();
      await this.db.passwordReset.create({ data: { userId: user.id, companyId: user.companyId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 30 * 60000) } });
      await this.mail.sendPasswordReset(user.email,token);
      if (process.env.NODE_ENV === 'test') return { ok: true, developmentResetToken: token };
    }
    return { ok: true };
  }
  async reset(dto: ResetDto) {
    const reset = await this.db.passwordReset.findUnique({ where: { tokenHash: hashToken(dto.token) } });
    if (!reset || reset.usedAt || reset.expiresAt <= new Date()) throw new BadRequestException('Invalid or expired reset token');
    await this.db.$transaction(async tx => {
      await tx.user.update({ where: { id: reset.userId }, data: { passwordHash: await bcrypt.hash(dto.password, 12) } });
      await tx.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } });
      await tx.session.updateMany({ where: { userId: reset.userId }, data: { revokedAt: new Date() } });
    });
    return { ok: true };
  }
}
@Controller('api/auth')
export class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService, @Inject(Db) private db: Db) {}
  @Post('onboard') onboard(@Body() dto: OnboardDto) { return this.auth.onboard(dto); }
  @Post('login') @HttpCode(200) login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.auth.login(dto, req, res); }
  @Post('logout') @HttpCode(200) logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.auth.logout(req, res); }
  @Post('forgot-password') @HttpCode(200) forgot(@Body() dto: ForgotDto) { return this.auth.forgot(dto); }
  @Post('reset-password') @HttpCode(200) reset(@Body() dto: ResetDto) { return this.auth.reset(dto); }
  @Get('me') async me(@Req() req: Request) { return actorFromRequest(this.db, req); }
}
