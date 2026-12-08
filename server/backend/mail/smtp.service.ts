import { BadGatewayException, Injectable } from '@nestjs/common';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { SetupService } from '../setup/setup.service';
import { decrypt } from '../utils/crypto.util';
import type { ServerProfile, SmtpConfigData } from '../shared/types';
import { accessGrantContent, type AccessGrantMessage } from './access-grant-email';
import { mailAddress } from './mail-address';

type SmtpSettings = NonNullable<Awaited<ReturnType<SetupService['getSmtpDeliverySettings']>>>;
type MailContent = Pick<SendMailOptions, 'text' | 'html' | 'attachments'>;

function displayName(profile: ServerProfile | null) {
  return profile?.name.replace(/[\x00-\x1f\x7f]+/g, ' ').trim() || 'CloudGate';
}

export class SmtpDeliveryError extends Error {
  constructor(message: string, readonly uncertain = false) {
    super(message);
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
      await this.send(settings, recipient, 'CloudGate SMTP test', { text: 'CloudGate can send email using the SMTP settings you tested.' });
    } catch (error) {
      throw new BadGatewayException(error instanceof SmtpDeliveryError ? error.message : 'CloudGate could not send the SMTP test email.');
    }
  }

  async sendGrant(recipient: string, message: AccessGrantMessage) {
    const settings = await this.setup.getSmtpDeliverySettings();
    if (!settings) throw new SmtpDeliveryError('Save complete SMTP settings before retrying this email.');
    const profile = await this.setup.getServerProfile();
    const senderName = displayName(profile);
    const content = await accessGrantContent(recipient, message, senderName, profile?.logoUrl);
    await this.send(settings, recipient, 'CloudGate application access', content, senderName);
  }

  async sendNotification(recipient: string, subject: string, text: string) {
    const settings = await this.setup.getSmtpDeliverySettings();
    if (!settings) throw new SmtpDeliveryError('Save complete SMTP settings to send job notifications.');
    await this.send(settings, recipient, subject, { text });
  }

  private async send(settings: SmtpSettings, recipient: string, subject: string, content: MailContent, senderName?: string) {
    const to = mailAddress(recipient);
    if (!to) throw new SmtpDeliveryError('The recipient email address is invalid.');
    let pass: string;
    try {
      pass = decrypt(settings.encryptedPassword);
    } catch {
      throw new SmtpDeliveryError('CloudGate could not read the saved SMTP password. Save it again in Settings.');
    }
    senderName ??= displayName(await this.setup.getServerProfile());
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
      if (error instanceof SmtpDeliveryError) throw error;
      throw smtpError(error);
    } finally {
      transport.close();
    }
  }
}

function smtpError(error: unknown) {
  const { code, command, responseCode } = (error ?? {}) as { code?: string; command?: string; responseCode?: number };
  if (code === 'EAUTH') return new SmtpDeliveryError('The SMTP server rejected authentication. Check the username and password.');
  if (responseCode && responseCode >= 400 && responseCode < 600) {
    return new SmtpDeliveryError(`The SMTP server rejected the message (SMTP ${responseCode}). Check the sender and recipient settings.`);
  }
  if (code === 'EDNS' || code === 'ECONNECTION' || command === 'CONN' || command === 'STARTTLS' || command?.startsWith('AUTH')) {
    return new SmtpDeliveryError('CloudGate could not connect to SMTP. Check the host, port, and encryption mode.');
  }
  return new SmtpDeliveryError('CloudGate did not receive delivery confirmation from SMTP. Retrying may send the email twice.', true);
}
