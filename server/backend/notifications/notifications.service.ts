import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';

@Injectable()
export class NotificationsService {
  constructor(private prisma: PrismaService) {}

  async create(data: { title: string; message: string; type?: string; userId?: string; metadata?: any }) {
    return this.prisma.notification.create({ data });
  }

  async getUnread() {
    const where: any = { read: false };
    const items = await this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' } });
    return items.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() }));
  }

  async markRead(id: string) {
    await this.prisma.notification.update({ where: { id }, data: { read: true } });
  }
}
