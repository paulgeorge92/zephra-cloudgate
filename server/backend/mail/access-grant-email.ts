import { readFile } from 'node:fs/promises';
import type { SendMailOptions } from 'nodemailer';
import sharp from 'sharp';
import { createServerLogoStorage } from '../setup/server-logo';
import { normalizeServerLogoUrl } from '../shared/server-branding';

export type AccessGrantMessage = {
  name: string;
  link?: URL;
  logoUrl?: string | null;
  privateAccess: boolean;
};

type InlineLogo = {
  src: string;
  attachment?: NonNullable<SendMailOptions['attachments']>[number];
};

const table = '<table role="presentation" cellspacing="0" cellpadding="0" border="0"';
const orange = '#f38020';
const buttonWidth = 280;
const privateNote = 'If you’re outside the private network, connect to Cloudflare WARP before opening the application.';
const missingLinkNote = 'Use the application address provided by your administrator.';

function escapeHtml(value: string) {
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

function actionMarkup(address: string) {
  return `<!--[if mso]><table role="presentation" width="${buttonWidth}" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
    ${table} class="grant-button" width="100%" style="width:100%;max-width:${buttonWidth}px;"><tr>
      <td align="center" bgcolor="${orange}" style="background-color:${orange};border-radius:6px;mso-padding-alt:13px 18px;">
        <a href="${address}" style="display:block;color:#15161a;font-size:15px;line-height:20px;font-weight:700;padding:13px 18px;text-decoration:none;mso-padding-alt:0;">Open application</a>
      </td></tr></table>
    <!--[if mso]></td></tr></table><![endif]-->
    <p style="margin:9px 0 0;font-size:13px;line-height:20px;overflow-wrap:anywhere;"><a href="${address}" style="color:#475569;text-decoration:underline;">${address}</a></p>`;
}

export async function accessGrantContent(
  recipient: string, message: AccessGrantMessage, instanceName: string, instanceLogoUrl?: string,
): Promise<Pick<SendMailOptions, 'text' | 'html' | 'attachments'>> {
  const [instanceLogo, appLogo] = await Promise.all([
    loadLogo(instanceLogoUrl, 'instance-logo'), loadLogo(message.logoUrl, 'application-logo'),
  ]);
  const attachments = [instanceLogo?.attachment, appLogo?.attachment].filter(attachment => attachment !== undefined);
  const appName = escapeHtml(message.name);
  const brand = escapeHtml(instanceName);
  const email = escapeHtml(recipient);
  const address = message.link?.href;
  const support = `If you weren’t expecting this access, contact your ${instanceName} administrator.`;
  const connectionNote = message.privateAccess ? privateNote : '';
  const text = [
    `You have access to ${message.name} through Cloudflare Access.`,
    `Sign in with ${recipient}.`,
    connectionNote,
    address ? `Open application: ${address}` : missingLinkNote,
    support,
  ].filter(Boolean).join('\n\n');

  const headerLogo = instanceLogo ? iconCell(instanceLogo, 40)
    : `<td width="40" height="40" align="center" valign="middle" bgcolor="${orange}" aria-hidden="true"
      style="width:40px;height:40px;border-radius:9px;color:#ffffff;font-size:24px;line-height:30px;">&#9729;&#65038;</td>`;
  const title = `<h1 style="margin:0;font-size:28px;line-height:34px;color:#1e2735;">You have access to ${appName}</h1>`;
  const appTitle = appLogo ? `${table}><tr>${iconCell(appLogo, 36)}<td width="10">&nbsp;</td><td valign="middle">${title}</td></tr></table>` : title;
  const privateInstructions = connectionNote ? `<p style="margin:0 0 12px;font-size:14px;line-height:21px;color:#4a586c;"><strong>Private access.</strong> ${escapeHtml(connectionNote)}</p>` : '';
  const action = address ? actionMarkup(escapeHtml(address))
    : `<p style="margin:0;font-size:14px;line-height:21px;color:#4a586c;">${missingLinkNote}</p>`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Access granted to ${appName}</title>
  <style>@media only screen and (max-width:480px) { .grant-button { max-width:100% !important; } }</style>
</head>
<body style="margin:0;padding:0;background-color:#f0f3f7;color:#1e2735;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Sign in to ${appName} with your authorized email address.</div>
  ${table} width="100%" bgcolor="#f0f3f7" style="width:100%;background-color:#f0f3f7;"><tr><td align="center" style="padding:16px 8px;">
    <!--[if mso]><table role="presentation" width="560" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
    ${table} width="100%" bgcolor="#ffffff" style="width:100%;max-width:560px;background-color:#ffffff;border:1px solid #dbe2eb;text-align:left;font-family:Arial,Helvetica,sans-serif;">
      <tr><td style="padding:20px 20px 16px;border-bottom:1px solid #e5e8ee;">
        ${table}><tr>${headerLogo}<td width="12">&nbsp;</td><td valign="middle" style="font-size:17px;line-height:22px;font-weight:700;color:#1e2735;">${brand}<br>
          <span style="font-size:12px;line-height:17px;font-weight:400;color:#535f71;">Application access</span></td></tr></table>
      </td></tr>
      <tr><td style="padding:23px 20px 17px;">
        <p style="margin:0 0 7px;font-size:12px;line-height:17px;font-weight:700;letter-spacing:0.6px;color:#146043;">ACCESS GRANTED</p>
        ${appTitle}
        <p style="margin:8px 0 0;font-size:15px;line-height:23px;color:#4a586c;">Sign in through Cloudflare Access with the address below.</p>
      </td></tr>
      <tr><td style="padding:0 20px 17px;">
        ${table} width="100%" bgcolor="#f6f8fb" style="width:100%;background-color:#f6f8fb;border-left:3px solid ${orange};"><tr><td style="padding:11px 14px;">
          <div style="font-size:12px;line-height:17px;font-weight:700;color:#535f71;">SIGN IN WITH</div>
          <div style="margin-top:2px;font-size:15px;line-height:22px;font-weight:700;color:#1e2735;overflow-wrap:anywhere;">${email}</div>
        </td></tr></table>
      </td></tr>
      <tr><td style="padding:0 20px 20px;">${privateInstructions}${action}</td></tr>
      <tr><td style="padding:14px 20px 19px;border-top:1px solid #e5e8ee;">
        <p style="margin:0;font-size:13px;line-height:20px;color:#535f71;">${escapeHtml(support)}</p>
      </td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body>
</html>`;
  return { text, html, attachments };
}
