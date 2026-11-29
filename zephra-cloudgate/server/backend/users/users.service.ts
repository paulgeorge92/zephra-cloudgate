import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CreateUserData, UpdateUserData, User, UserRole } from '../shared/types';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { requireEmail } from './identity.util';

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private cloudflare: CloudflareService,
  ) {}

  async findAll(page?: number, per_page?: number): Promise<{ response: User[], total_count: number }> {
    const skip = ((page || 1) - 1) * (per_page || 10);
    const take = per_page || 10;

    const [users, total_count] = await Promise.all([
      this.prisma.user.findMany({
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          cloudflareId: true,
          createdAt: true,
          updatedAt: true,
        },
        skip,
        take,
        orderBy: { createdAt: 'desc' }
      }),
      this.prisma.user.count()
    ]);

    return {
      response: users.map((u) => ({
        ...u,
        role: u.role as UserRole,
        cloudflareId: u.cloudflareId || undefined,
        createdAt: u.createdAt.toISOString(),
        updatedAt: u.updatedAt.toISOString(),
      })),
      total_count
    };
  }

  async findOne(id: string): Promise<User> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        cloudflareId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) throw new NotFoundException('Directory user not found.');
    return {
      ...user,
      role: user.role as UserRole,
      cloudflareId: user.cloudflareId || undefined,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }

  async create(data: CreateUserData): Promise<User> {
    this.validateDirectoryRole(data?.role);
    const email = requireEmail(data.email);
    const user = await this.writeDirectoryUser(() => this.prisma.user.create({
      data: {
        name: data.name,
        email,
        role: data.role,
      },
    }));

    // Sync to Cloudflare if user is a MEMBER
    if (user.role === 'MEMBER') {
      try {
        const cfRes = await this.cloudflare.addAccountMemberByRole(user.name, user.email, 'MEMBER');
        if (cfRes?.id) {
          await this.prisma.user.update({
            where: { id: user.id },
            data: { cloudflareId: cfRes.id },
          });
          user.cloudflareId = cfRes.id;
        }
      } catch (e) {
        console.error('Failed to sync user creation to Cloudflare:', e);
      }
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role as UserRole,
      cloudflareId: user.cloudflareId || undefined,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }

  async update(id: string, data: UpdateUserData): Promise<User> {
    const userBefore = await this.prisma.user.findUnique({ where: { id } });
    if (!userBefore) throw new NotFoundException('Directory user not found.');
    if (data.role !== undefined && data.role !== userBefore.role) this.validateDirectoryRole(data.role);
    const email = data.email === undefined ? undefined : requireEmail(data.email);
    const updated = await this.writeDirectoryUser(() => this.prisma.user.update({
      where: { id },
      data: { name: data.name, email, role: data.role },
    }));

    // Setting a directory role never grants console access.
    if (data.role === 'MEMBER' && userBefore.role !== data.role) {
      try {
        await this.cloudflare.updateAccountMemberRoleByEmail(
          updated.email,
          data.role,
          updated.cloudflareId || undefined,
        );
      } catch (e) {
        console.error('Failed to sync user update to Cloudflare:', e);
      }
    }
    return {
      id: updated.id,
      email: updated.email,
      name: updated.name,
      role: updated.role as UserRole,
      cloudflareId: updated.cloudflareId || undefined,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async delete(id: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('Directory user not found.');
    if (user.role !== 'GUEST' || user.cloudflareId) {
      try {
        await this.cloudflare.deleteAccountMemberByEmail(user.email, user.cloudflareId || undefined);
      } catch (e) {
        console.error('Failed to sync user deletion to Cloudflare:', e);
      }
    }
    await this.prisma.user.delete({ where: { id } });
  }

  private validateDirectoryRole(role: unknown) {
    if (role !== 'MEMBER' && role !== 'GUEST') {
      throw new BadRequestException('Choose a valid directory role.');
    }
  }

  private async writeDirectoryUser<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('A directory account already uses this email.');
      }
      throw error;
    }
  }
}
