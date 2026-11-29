import { BadRequestException } from '@nestjs/common';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function requireEmail(email: unknown): string {
  const normalized = typeof email === 'string' ? normalizeEmail(email) : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) {
    throw new BadRequestException('Enter a valid email address.');
  }
  return normalized;
}
