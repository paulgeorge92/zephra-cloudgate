import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import axios from 'axios';
import { PrismaService } from '../prisma.service';
import type { TelegramSettings } from '../shared/types';
import { decrypt, encrypt } from '../utils/crypto.util';

const configurationKey = 'telegram_notifications';
interface SavedTelegram {
  chatId: string;
  encryptedToken: string;
}

export class TelegramDeliveryError extends Error {
  constructor(message: string, readonly uncertain = false) {
    super(message);
  }
}

@Injectable()
export class TelegramService {
  constructor(private readonly db: PrismaService) {}

  private async saved(db: Pick<PrismaService, 'configuration'> = this.db): Promise<SavedTelegram | null> {
    const row = await db.configuration.findFirst({ where: { name: configurationKey }, orderBy: { id: 'asc' } });
    if (!row) return null;
    try {
      const value: unknown = JSON.parse(row.value);
      if (value && typeof value === 'object' && 'chatId' in value && 'encryptedToken' in value &&
          typeof value.chatId === 'string' && validChat(value.chatId) &&
          typeof value.encryptedToken === 'string' && value.encryptedToken) {
        return { chatId: value.chatId, encryptedToken: value.encryptedToken };
      }
    } catch {
      return null;
    }
    return null;
  }

  async settings(): Promise<TelegramSettings> {
    const saved = await this.saved();
    return { chatId: saved?.chatId ?? '', tokenConfigured: !!saved };
  }

  private async settingsFromDraft(value: unknown, db?: Pick<PrismaService, 'configuration'>): Promise<SavedTelegram> {
    if (!value || typeof value !== 'object' || !('chatId' in value) || typeof value.chatId !== 'string') {
      throw new BadRequestException('Enter a Telegram chat ID.');
    }
    const chatId = value.chatId.trim().toLowerCase();
    if (!validChat(chatId)) throw new BadRequestException('Enter a numeric Telegram chat ID or an @channel username.');
    const token = 'token' in value && value.token !== undefined ? value.token : '';
    if (typeof token !== 'string') throw new BadRequestException('Enter a valid Telegram bot token.');
    if (token.trim()) {
      if (!validToken(token.trim())) throw new BadRequestException('Enter a valid Telegram bot token from BotFather.');
      return { chatId, encryptedToken: encrypt(token.trim()) };
    }
    const saved = await this.saved(db);
    if (!saved) throw new BadRequestException('Enter a Telegram bot token from BotFather.');
    return { chatId, encryptedToken: saved.encryptedToken };
  }

  async save(value: unknown): Promise<TelegramSettings> {
    return this.db.$transaction(async tx => {
      const settings = await this.settingsFromDraft(value, tx);
      const valueToStore = JSON.stringify(settings);
      const existing = await tx.configuration.findFirst({ where: { name: configurationKey }, orderBy: { id: 'asc' } });
      if (existing) {
        await tx.configuration.update({ where: { id: existing.id }, data: { value: valueToStore } });
        await tx.configuration.deleteMany({ where: { name: configurationKey, id: { not: existing.id } } });
      } else {
        await tx.configuration.create({ data: { name: configurationKey, value: valueToStore } });
      }
      return { chatId: settings.chatId, tokenConfigured: true };
    });
  }

  async remove(): Promise<TelegramSettings> {
    await this.db.configuration.deleteMany({ where: { name: configurationKey } });
    return { chatId: '', tokenConfigured: false };
  }

  async test(value: unknown) {
    const settings = await this.settingsFromDraft(value);
    try {
      await this.deliver(settings, 'CloudGate test message. Telegram notifications can reach this chat.');
    } catch (error) {
      throw new BadGatewayException(error instanceof TelegramDeliveryError ? error.message : 'CloudGate could not send the Telegram test.');
    }
  }

  async sendNotification(chatId: string, subject: string, text: string) {
    const settings = await this.saved();
    if (!settings || settings.chatId !== chatId) throw new TelegramDeliveryError('The saved Telegram destination changed before delivery.');
    await this.deliver(settings, [subject, text].join('\n\n'));
  }

  private async deliver(settings: SavedTelegram, message: string) {
    let token: string;
    try {
      token = decrypt(settings.encryptedToken);
      if (!validToken(token)) throw new Error();
    } catch {
      throw new TelegramDeliveryError('CloudGate could not read the saved Telegram token. Save it again in Settings.');
    }
    let response;
    try {
      const text = message.length > 4000 ? message.slice(0, 3960) + '\n… Additional details in CloudGate.' : message;
      response = await axios.post<{ ok?: boolean; result?: { message_id?: number }; error_code?: number }>(
        `https://api.telegram.org/bot${token}/sendMessage`,
        { chat_id: settings.chatId, text, link_preview_options: { is_disabled: true } },
        { timeout: 15_000, maxRedirects: 0, validateStatus: () => true },
      );
    } catch {
      throw new TelegramDeliveryError('CloudGate did not receive delivery confirmation from Telegram.', true);
    }
    if (response.status === 200 && response.data?.ok === true && Number.isInteger(response.data.result?.message_id)) return;
    switch (response.data?.error_code ?? response.status) {
      case 400: throw new TelegramDeliveryError('Telegram rejected the destination or message. Check the chat ID and bot permissions.');
      case 401:
      case 404: throw new TelegramDeliveryError('Telegram rejected the bot token. Check the token from BotFather.');
      case 403: throw new TelegramDeliveryError('Telegram blocked the send. Start a chat with the bot or allow it to post in the destination.');
      case 429: throw new TelegramDeliveryError('Telegram rate-limited this message.');
      default: throw new TelegramDeliveryError('CloudGate did not receive delivery confirmation from Telegram.', true);
    }
  }
}

function validChat(value: string) {
  return /^-?[1-9]\d{0,15}$/.test(value) || /^@[a-z][a-z0-9_]{4,31}$/i.test(value);
}

function validToken(value: string) {
  return /^\d{1,20}:[A-Za-z0-9_-]{20,100}$/.test(value);
}
