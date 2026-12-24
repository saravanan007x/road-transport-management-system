import { BadRequestException, Body, Controller, Get, HttpCode, HttpException, HttpStatus, Inject, Injectable, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { Db } from './db';
import { actorFromRequest, defaults, hashToken, newToken } from './security';
import { MailService } from './mail';
import { recordAuthFailure, recordAuthLockout } from './logger';

class OnboardDto { @IsString() @IsNotEmpty() companyName!: string; @IsString() @IsNotEmpty() address!: string; @IsString() @IsNotEmpty() phone!: string; @IsEmail() companyEmail!: string; @IsOptional() @IsString() gstin?: string; @IsString() @IsNotEmpty() ownerName!: string; @IsEmail() ownerEmail!: string; @IsString() @MinLength(12) password!: string; }
class LoginDto { @IsEmail() email!: string; @IsString() password!: string; }
class ForgotDto { @IsEmail() email!: string; }
class ResetDto { @IsString() token!: string; @IsString() @MinLength(12) password!: string; }

// Precomputed dummy bcrypt hash for constant-time comparison when an account does not exist
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('dummy-timing-equalization-value-2026!', 10);

// Per-account + IP sliding-window brute-force lockout (15-minute window)
const failedLoginAttempts = new Map<string, number[]>();
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export function clearFailedLoginCounters() {
  failedLoginAttempts.clear();
}

function maxFailedAttempts(): number {
  if (process.env.LOGIN_LOCKOUT_THRESHOLD) return Number(process.env.LOGIN_LOCKOUT_THRESHOLD);
  return process.env.NODE_ENV === 'test' ? 50 : 10;
}

function cookieOptions() {
  const secure = process.env.COOKIE_SECURE !== undefined
    ? process.env.COOKIE_SECURE === 'true'
    : ['production', 'staging'].includes(process.env.NODE_ENV || '');
  const ttlDays = Math.min(30, Math.max(1, Number(process.env.SESSION_TTL_DAYS || 7)));
  return { httpOnly: true, secure, sameSite: 'lax' as const, path: '/', maxAge: ttlDays * 86400000 };
}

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
    const email = dto.email.trim().toLowerCase();
    const lockKey = `${email}|${req?.ip || 'unknown'}`;
    const now = Date.now();
    const recent = (failedLoginAttempts.get(lockKey) || []).filter(ts => now - ts < LOCKOUT_WINDOW_MS);
    if (recent.length >= maxFailedAttempts()) {
      recordAuthLockout();
      if (res?.setHeader) res.setHeader('Retry-After', String(Math.ceil(LOCKOUT_WINDOW_MS / 1000)));
      throw new HttpException('Too many failed sign-in attempts. Please wait 15 minutes or reset your password.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const user = await this.db.user.findUnique({ where: { email }, include: { company: true } });
    const hashToCompare = user?.passwordHash || DUMMY_PASSWORD_HASH;
    const passwordMatches = await bcrypt.compare(dto.password, hashToCompare);

    if (!user || !user.active || (user.company && !user.company.active) || !passwordMatches) {
      recent.push(now);
      failedLoginAttempts.set(lockKey, recent);
      recordAuthFailure();
      if (user?.companyId && this.db.auditEvent?.create) {
        await this.db.auditEvent.create({
          data: { companyId: user.companyId, actorId: user.id, action: 'AUTH_LOGIN_FAILED', entity: 'session', entityId: user.id, detail: { ip: req?.ip || null } }
        }).catch(() => {});
      }
      throw new UnauthorizedException('Invalid credentials');
    }

    failedLoginAttempts.delete(lockKey);
    const token = newToken();
    const opts = cookieOptions();
    await this.db.session.create({
      data: {
        userId: user.id,
        companyId: user.companyId,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + opts.maxAge),
        ip: req?.ip,
        userAgent: req?.headers?.['user-agent']?.slice(0, 255)
      }
    });
    if (user.companyId && this.db.auditEvent?.create) {
      await this.db.auditEvent.create({
        data: { companyId: user.companyId, actorId: user.id, action: 'AUTH_LOGIN_SUCCESS', entity: 'session', entityId: user.id, detail: { ip: req?.ip || null } }
      }).catch(() => {});
    }
    res.cookie('sid', token, opts);
    return { ok: true };
  }

  async refresh(req: Request, res: Response) {
    const oldToken = req.cookies?.sid;
    if (!oldToken || typeof oldToken !== 'string') throw new UnauthorizedException();
    const oldHash = hashToken(oldToken);
    const session = await this.db.session.findUnique({ where: { tokenHash: oldHash }, include: { user: { include: { company: true } } } });
    if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.active || (session.user.company && !session.user.company.active)) {
      throw new UnauthorizedException();
    }
    const nextToken = newToken();
    const opts = cookieOptions();
    await this.db.$transaction(async tx => {
      await tx.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      await tx.session.create({
        data: {
          userId: session.userId,
          companyId: session.companyId,
          tokenHash: hashToken(nextToken),
          expiresAt: new Date(Date.now() + opts.maxAge),
          ip: req.ip,
          userAgent: req.headers['user-agent']?.slice(0, 255)
        }
      });
    });
    res.cookie('sid', nextToken, opts);
    return { ok: true, rotated: true };
  }

  async logout(req: Request, res: Response) {
    const token = req.cookies?.sid;
    if (token) await this.db.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { revokedAt: new Date() } });
    const opts = cookieOptions();
    res.clearCookie('sid', { httpOnly: opts.httpOnly, secure: opts.secure, sameSite: opts.sameSite, path: '/' });
    return { ok: true };
  }

  async forgot(dto: ForgotDto) {
    const user = await this.db.user.findUnique({ where: { email: dto.email.trim().toLowerCase() } });
    if (user?.active) {
      const token = newToken();
      await this.db.passwordReset.create({ data: { userId: user.id, companyId: user.companyId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 30 * 60000) } });
      await this.mail.sendPasswordReset(user.email, token);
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
  @Post('refresh') @HttpCode(200) refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.auth.refresh(req, res); }
  @Post('logout') @HttpCode(200) logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.auth.logout(req, res); }
  @Post('forgot-password') @HttpCode(200) forgot(@Body() dto: ForgotDto) { return this.auth.forgot(dto); }
  @Post('reset-password') @HttpCode(200) reset(@Body() dto: ResetDto) { return this.auth.reset(dto); }
  @Get('me') async me(@Req() req: Request) { return actorFromRequest(this.db, req); }
}
