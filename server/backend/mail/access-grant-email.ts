import { brandOrange, compactNotice, escapeHtml, mailTable } from './compact-notice';

export type AccessGrantMessage = {
  name: string;
  link?: URL;
  logoUrl?: string | null;
  privateAccess: boolean;
};

const buttonWidth = 280;
const privateNote = 'If you’re outside the private network, connect to Cloudflare WARP before opening the application.';
const missingLinkNote = 'Use the application address provided by your administrator.';

function actionMarkup(address: string) {
  return `<!--[if mso]><table role="presentation" width="${buttonWidth}" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
    ${mailTable} class="grant-button" width="100%" style="width:100%;max-width:${buttonWidth}px;"><tr>
      <td align="center" bgcolor="${brandOrange}" style="background-color:${brandOrange};border-radius:6px;mso-padding-alt:13px 18px;">
        <a href="${address}" style="display:block;color:#15161a;font-size:15px;line-height:20px;font-weight:700;padding:13px 18px;text-decoration:none;mso-padding-alt:0;">Open application</a>
      </td></tr></table>
    <!--[if mso]></td></tr></table><![endif]-->
    <p style="margin:9px 0 0;font-size:13px;line-height:20px;overflow-wrap:anywhere;"><a href="${address}" style="color:#475569;text-decoration:underline;">${address}</a></p>`;
}

export function accessGrantContent(
  recipient: string, message: AccessGrantMessage, instanceName: string, instanceLogoUrl?: string,
) {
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

  const privateInstructions = connectionNote ? `<p style="margin:0 0 12px;font-size:14px;line-height:21px;color:#4a586c;"><strong>Private access.</strong> ${escapeHtml(connectionNote)}</p>` : '';
  const action = address ? actionMarkup(escapeHtml(address))
    : `<p style="margin:0;font-size:14px;line-height:21px;color:#4a586c;">${missingLinkNote}</p>`;

  return compactNotice({ name: instanceName, logoUrl: instanceLogoUrl }, {
    title: `You have access to ${message.name}`,
    channel: 'Application access',
    status: { text: 'ACCESS GRANTED', tone: 'success' },
    description: ['Sign in through Cloudflare Access with the address below.'],
    preheader: `Sign in to ${message.name} with your authorized email address.`,
    logoUrl: message.logoUrl,
    logoInTitle: true,
    buttonStyles: '@media only screen and (max-width:480px) { .grant-button { max-width:100% !important; } }',
    body: () => `<div style="margin-bottom:17px;">
      ${mailTable} width="100%" bgcolor="#f6f8fb" style="width:100%;background-color:#f6f8fb;border-left:3px solid ${brandOrange};"><tr><td style="padding:11px 14px;">
        <div style="font-size:12px;line-height:17px;font-weight:700;color:#535f71;">SIGN IN WITH</div>
        <div style="margin-top:2px;font-size:15px;line-height:22px;font-weight:700;color:#1e2735;overflow-wrap:anywhere;">${email}</div>
      </td></tr></table></div>${privateInstructions}${action}`,
    footer: support,
  }, text);
}
