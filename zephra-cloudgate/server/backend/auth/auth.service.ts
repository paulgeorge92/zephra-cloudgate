import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, type LocalAdmin } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import type { AuthResponse, SetupAdminData, UpdateAdminProfileData, UpdateAdminProfileResult, User } from '../shared/types';
import { normalizeEmail, requireEmail } from '../users/identity.util';
import * as bcrypt from 'bcrypt';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  async login(email: unknown, password: unknown): Promise<AuthResponse> {
    const admin = await this.prisma.localAdmin.findUnique({ where: { slot: 1 } });
    if (!admin?.password || typeof email !== 'string' || normalizeEmail(email) !== normalizeEmail(admin.email) ||
        typeof password !== 'string' || !(await bcrypt.compare(password, admin.password))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    return this.createSession(admin);
  }

  async createAdmin(data: SetupAdminData): Promise<AuthResponse> {
    const email = requireEmail(data?.email);
    const name = typeof data?.name === 'string' ? data.name.trim() : '';
    if (!name) throw new BadRequestException('Name is required.');
    const password = this.requireNewPassword(data.password);

    try {
      const admin = await this.prisma.localAdmin.create({
        data: { slot: 1, email, name, password: await bcrypt.hash(password, 10) },
      });
      return this.createSession(admin);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Admin already exists');
      }
      throw error;
    }
  }

  async getSessionUser(id: string, version: number): Promise<User> {
    const admin = await this.prisma.localAdmin.findUnique({ where: { slot: 1, id } });
    if (!admin?.password || admin.sessionVersion !== version) {
      throw new UnauthorizedException('Session expired. Sign in again.');
    }
    return this.profile(admin);
  }

  async updateAdminProfile(id: string, data: UpdateAdminProfileData): Promise<UpdateAdminProfileResult> {
    if (typeof data?.currentPassword !== 'string' || !data.currentPassword) {
      throw new BadRequestException('Current password is required to update the admin account.');
    }
    const email = data.email === undefined ? undefined : requireEmail(data.email);
    const newPassword = data.password === undefined ? undefined : this.requireNewPassword(data.password);

    const admin = await this.prisma.localAdmin.findUnique({ where: { slot: 1, id } });
    if (!admin?.password || !(await bcrypt.compare(data.currentPassword, admin.password))) {
      throw new BadRequestException('Incorrect current password.');
    }

    const emailChanged = email !== undefined && email !== admin.email;
    if (!emailChanged && newPassword === undefined) {
      return { user: this.profile(admin), signInRequired: false };
    }
    if (newPassword !== undefined && await bcrypt.compare(newPassword, admin.password)) {
      throw new BadRequestException('Choose a new password different from your current password.');
    }
    const password = newPassword === undefined ? undefined : await bcrypt.hash(newPassword, 10);
    try {
      const updated = await this.prisma.localAdmin.update({
        where: { slot: 1, id, sessionVersion: admin.sessionVersion, email: admin.email },
        data: {
          email: emailChanged ? email : undefined,
          password,
          sessionVersion: password === undefined ? undefined : { increment: 1 },
        },
      });
      return { user: this.profile(updated), signInRequired: password !== undefined };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('The admin account changed. Reload or sign in again before retrying.');
      }
      throw error;
    }
  }

  private requireNewPassword(password: unknown): string {
    if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
      throw new BadRequestException('Use a password with at least 8 characters and at most 72 UTF-8 bytes.');
    }
    return password;
  }

  private createSession(admin: LocalAdmin): AuthResponse {
    return {
      access_token: this.jwtService.sign({ sub: admin.id, ver: admin.sessionVersion }),
      user: this.profile(admin),
    };
  }

  private profile(admin: LocalAdmin): User {
    return {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: 'ADMIN',
      createdAt: admin.createdAt.toISOString(),
      updatedAt: admin.updatedAt.toISOString(),
    };
  }
}
