import { BadGatewayException, Injectable } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { SetupService } from '../setup/setup.service';
import { decrypt } from '../utils/crypto.util';
import type { ServerProfile, SmtpConfigData } from '../shared/types';
import { accessGrantContent, type AccessGrantMessage } from './access-grant-email';
import type { MailContent } from './compact-notice';
import { mailAddress } from './mail-address';
import { notificationEmailContent, smtpTestContent } from './notification-email';
import { logServerError, protectError } from '../shared/server-logging';

type SmtpSettings = NonNullable<Awaited<ReturnType<SetupService['getSmtpDeliverySettings']>>>;

function displayName(profile: ServerProfile | null) {
  return profile?.name.replace(/[\x00-\x1f\x7f]+/g, ' ').trim() || 'CloudGate';
}

export class SmtpDeliveryError extends Error {
  constructor(message: string, readonly uncertain = false, cause?: unknown) {
    super(message, { cause });
    this.name = 'SmtpDeliveryError';
  }
}

@Injectable()
export class SmtpService {
  constructor(private readonly setup: SetupService) {}

  async configured() {
    return !!await this.setup.getSmtpDeliverySettings();
  }

  async test(recipient: string, draft: SmtpConfigData) {
    const settings = await this.setup.getSmtpTestSettings(draft);
    try {
      const brand = await this.brand();
      await this.send(settings, recipient, 'CloudGate SMTP test', await smtpTestContent(recipient, brand), brand.name);
    } catch (error) {
      throw new BadGatewayException(error instanceof SmtpDeliveryError ? error.message : 'CloudGate could not send the SMTP test email.', { cause: error });
    }
  }

  async sendGrant(recipient: string, message: AccessGrantMessage) {
    const settings = await this.setup.getSmtpDeliverySettings();
    if (!settings) throw new SmtpDeliveryError('Save complete SMTP settings before retrying this email.');
    const brand = await this.brand();
    const content = await accessGrantContent(recipient, message, brand.name, brand.logoUrl);
    await this.send(settings, recipient, 'CloudGate application access', content, brand.name);
  }

  async sendNotification(recipient: string, subject: string, text: string, details?: string | null) {
    const settings = await this.setup.getSmtpDeliverySettings();
    if (!settings) throw new SmtpDeliveryError('Save complete SMTP settings to send job notifications.');
    const brand = await this.brand();
    await this.send(settings, recipient, subject, await notificationEmailContent(subject, text, brand, details), brand.name);
  }

  private async brand() {
    const profile = await this.setup.getServerProfile();
    return { name: displayName(profile), logoUrl: profile?.logoUrl };
  }

  private async send(settings: SmtpSettings, recipient: string, subject: string, content: MailContent, senderName: string) {
    const to = mailAddress(recipient);
    if (!to) throw new SmtpDeliveryError('The recipient email address is invalid.');
    let pass: string;
    try {
      pass = decrypt(settings.encryptedPassword);
    } catch (error) {
      protectError(error, [settings.encryptedPassword]);
      throw new SmtpDeliveryError('CloudGate could not read the saved SMTP password. Save it again in Settings.', false, error);
    }
    const transport = nodemailer.createTransport({
      host: settings.host, port: settings.port, secure: settings.encryption === 'SSL', requireTLS: settings.encryption === 'TLS',
      ignoreTLS: settings.encryption === 'NONE', auth: { user: settings.username, pass },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000, dnsTimeout: 10000,
      disableFileAccess: true, disableUrlAccess: true,
    });
    try {
      const result = await transport.sendMail({ from: { name: senderName, address: settings.sender }, to: { name: '', address: to }, subject, ...content });
      if (!result.accepted.length || result.rejected.length) throw new SmtpDeliveryError('The SMTP server rejected the recipient.');
    } catch (error) {
      logServerError('SmtpService.send', protectError(error, [pass, settings.username, settings.encryptedPassword, to, subject, content.text, content.html]),
        { provider: 'SMTP', stage: 'send' });
      if (error instanceof SmtpDeliveryError) throw error;
      throw smtpError(error);
    } finally {
      transport.close();
    }
  }
}

function smtpError(error: unknown) {
  const { code, command, responseCode } = (error ?? {}) as { code?: string; command?: string; responseCode?: number };
  if (code === 'EAUTH') return new SmtpDeliveryError('The SMTP server rejected authentication. Check the username and password.', false, error);
  if (responseCode && responseCode >= 400 && responseCode < 600) {
    return new SmtpDeliveryError(`The SMTP server rejected the message (SMTP ${responseCode}). Check the sender and recipient settings.`, false, error);
  }
  if (code === 'EDNS' || code === 'ECONNECTION' || command === 'CONN' || command === 'STARTTLS' || command?.startsWith('AUTH')) {
    return new SmtpDeliveryError('CloudGate could not connect to SMTP. Check the host, port, and encryption mode.', false, error);
  }
  return new SmtpDeliveryError('CloudGate did not receive delivery confirmation from SMTP. Retrying may send the email twice.', true, error);
}
