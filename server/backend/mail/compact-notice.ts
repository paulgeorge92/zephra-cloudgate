import { readFile } from 'node:fs/promises';
import type { SendMailOptions } from 'nodemailer';
import sharp from 'sharp';
import { createServerLogoStorage } from '../setup/server-logo';
import { normalizeServerLogoUrl } from '../shared/server-branding';

export type MailContent = Pick<SendMailOptions, 'text' | 'html' | 'attachments'>;
export type MailBrand = { name: string; logoUrl?: string };

type InlineLogo = {
  src: string;
  attachment?: NonNullable<SendMailOptions['attachments']>[number];
};

type Notice = {
  title: string;
  channel: string;
  status?: { text: string; tone: 'success' | 'error' | 'neutral' };
  description?: string[];
  preheader?: string;
  logoUrl?: string | null;
  logoInTitle?: boolean;
  buttonStyles?: string;
  body: (logo?: InlineLogo) => string;
  footer?: string;
};

export const mailTable = '<table role="presentation" cellspacing="0" cellpadding="0" border="0"';
export const brandOrange = '#f38020';
const statusColors = { success: '#146043', error: '#a02127', neutral: '#285b93' };

export function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function loadLogo(value: string | null | undefined, imageId: string): Promise<InlineLogo | undefined> {
  try {
    const url = value && normalizeServerLogoUrl(value);
    if (!url) return;
    if (url.startsWith('https://')) return { src: url };
    const data = url === '/logo.png' ? await readFile('public/logo.png') : await createServerLogoStorage().read(url);
    if (!data) return;
    const content = await sharp(data, { limitInputPixels: 16_777_216, failOn: 'warning' })
      .resize(80, 80, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    const cid = `${imageId}@cloudgate`;
    return { src: `cid:${cid}`, attachment: { filename: `${imageId}.png`, contentType: 'image/png', cid, content } };
  } catch {
    // A missing or unreadable logo should never prevent delivery.
  }
}

function iconCell(image: InlineLogo, size: number) {
  return `<td width="${size}" valign="middle"><img src="${escapeHtml(image.src)}" alt="" width="${size}" height="${size}"
    style="display:block;width:${size}px;height:${size}px;border:0;border-radius:8px;object-fit:contain;"></td>`;
}

export function withLogo(content: string, logo?: InlineLogo) {
  return logo ? `${mailTable}><tr>${iconCell(logo, 36)}<td width="10">&nbsp;</td><td valign="middle">${content}</td></tr></table>` : content;
}

export async function compactNotice(brand: MailBrand, notice: Notice, text: string): Promise<MailContent> {
  const [instanceLogo, contentLogo] = await Promise.all([
    loadLogo(brand.logoUrl, 'instance-logo'), loadLogo(notice.logoUrl, 'application-logo'),
  ]);
  const attachments = [instanceLogo?.attachment, contentLogo?.attachment].filter(attachment => attachment !== undefined);
  const headerLogo = instanceLogo ? iconCell(instanceLogo, 40)
    : `<td width="40" height="40" align="center" valign="middle" bgcolor="${brandOrange}" aria-hidden="true"
      style="width:40px;height:40px;border-radius:9px;color:#ffffff;font-size:24px;line-height:30px;">&#9729;&#65038;</td>`;
  const title = escapeHtml(notice.title);
  const heading = `<h1 style="margin:0;font-size:28px;line-height:34px;color:#1e2735;overflow-wrap:anywhere;">${title}</h1>`;
  const status = notice.status ? `<p style="margin:0 0 7px;font-size:12px;line-height:17px;font-weight:700;letter-spacing:0.6px;color:${statusColors[notice.status.tone]};">${escapeHtml(notice.status.text)}</p>` : '';
  const description = notice.description?.length ? `<p style="margin:8px 0 0;font-size:15px;line-height:23px;color:#4a586c;">${notice.description.map(escapeHtml).join('<br>')}</p>` : '';
  const footer = notice.footer ? `<tr><td style="padding:14px 20px 19px;border-top:1px solid #e5e8ee;"><p style="margin:0;font-size:13px;line-height:20px;color:#535f71;">${escapeHtml(notice.footer)}</p></td></tr>` : '';
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  ${notice.buttonStyles ? `<style>${notice.buttonStyles}</style>` : ''}
</head>
<body style="margin:0;padding:0;background-color:#f0f3f7;color:#1e2735;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(notice.preheader ?? notice.title)}</div>
  ${mailTable} width="100%" bgcolor="#f0f3f7" style="width:100%;background-color:#f0f3f7;"><tr><td align="center" style="padding:16px 8px;">
    <!--[if mso]><table role="presentation" width="560" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
    ${mailTable} width="100%" bgcolor="#ffffff" style="width:100%;max-width:560px;background-color:#ffffff;border:1px solid #dbe2eb;text-align:left;font-family:Arial,Helvetica,sans-serif;">
      <tr><td style="padding:20px 20px 16px;border-bottom:1px solid #e5e8ee;">
        ${mailTable}><tr>${headerLogo}<td width="12">&nbsp;</td><td valign="middle" style="font-size:17px;line-height:22px;font-weight:700;color:#1e2735;">${escapeHtml(brand.name)}<br>
          <span style="font-size:12px;line-height:17px;font-weight:400;color:#535f71;">${escapeHtml(notice.channel)}</span></td></tr></table>
      </td></tr>
      <tr><td style="padding:23px 20px 17px;">${status}${notice.logoInTitle ? withLogo(heading, contentLogo) : heading}${description}</td></tr>
      <tr><td style="padding:0 20px 20px;">${notice.body(contentLogo)}</td></tr>
      ${footer}
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body>
</html>`;
  return { text, html, attachments };
}

export function noticePanel(content: string) {
  return `${mailTable} width="100%" bgcolor="#f6f8fb" style="width:100%;background-color:#f6f8fb;border-left:3px solid ${brandOrange};"><tr><td style="padding:12px 14px;">${content}</td></tr></table>`;
}
