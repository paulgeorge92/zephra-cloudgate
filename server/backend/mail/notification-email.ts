import type { GatewayWeekSummary } from '../notifications/gateway-weekly-insights';
import { formatGatewayLogTime } from '../shared/gateway-log-time';
import { gatewayLogTimeZone } from '../shared/types';
import { compactNotice, escapeHtml, noticePanel, withLogo, type MailBrand } from './compact-notice';

export type ImportEmailSummary = {
  counts: { dns: number; network: number; http: number; sessions?: number; duplicates: number };
  eventRange: { from: string; to: string } | 'unavailable' | null;
  problems: string[];
  notes: string[];
};

type ImportEmailContext = { kind: 'import'; trigger: 'manual' | 'scheduled'; failed: boolean; partial?: boolean };
export type ImportEmailDetails = ImportEmailContext & ImportEmailSummary & { durationMs: number };
type LegacyImportEmailDetails = ImportEmailContext & Omit<ImportEmailSummary, 'eventRange'> & { startedAt: string; finishedAt: string };

export type ServiceEmailDetails = {
  kind: 'service';
  target: 'origin' | 'tunnel';
  name: string;
  checkedAt: string;
  recovered: boolean;
  logoUrl?: string | null;
};

export type NotificationEmailDetails = ServiceEmailDetails
  | ImportEmailDetails | LegacyImportEmailDetails
  | ({ kind: 'weekly' } & GatewayWeekSummary);

type Notice = Parameters<typeof compactNotice>[1];
const label = 'font-size:12px;line-height:18px;font-weight:700;letter-spacing:0.5px;color:#535f71;';
const paragraph = 'margin:0;font-size:14px;line-height:21px;color:#485568;overflow-wrap:anywhere;';
const number = new Intl.NumberFormat('en-IN');
const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: gatewayLogTimeZone });

function identity(labelText: string, value: string) {
  return `<p style="${label}margin:0 0 3px;">${labelText}</p><p style="margin:0;font-size:17px;line-height:23px;font-weight:700;color:#1e2735;overflow-wrap:anywhere;">${escapeHtml(value)}</p>`;
}

export function smtpTestContent(recipient: string, brand: MailBrand) {
  const text = 'CloudGate can send email using the SMTP settings you tested.';
  return compactNotice(brand, {
    title: 'SMTP test succeeded', channel: 'Mail settings', status: { text: 'TEST EMAIL', tone: 'success' },
    description: ['This test email was sent using the SMTP settings you entered in CloudGate.'],
    body: () => noticePanel(identity('DELIVERED TO', recipient)),
    footer: 'Save your SMTP settings in CloudGate to use them for future notifications.',
  }, text);
}

export function importEmailTiming(details: ImportEmailDetails | LegacyImportEmailDetails) {
  const trigger = details.trigger === 'manual' ? 'Manual import' : 'Scheduled import';
  if (!('durationMs' in details)) {
    return [trigger, `Started ${formatGatewayLogTime(details.startedAt, true)}`, `Finished ${formatGatewayLogTime(details.finishedAt, true)}`];
  }
  const range = details.eventRange;
  let rangeText = 'No log events returned';
  if (range === 'unavailable') rangeText = 'Event timestamps unavailable';
  else if (range) rangeText = `${formatGatewayLogTime(range.from, true)} to ${formatGatewayLogTime(range.to, true)}`;
  const seconds = Math.max(0, Math.floor(details.durationMs / 1000));
  const duration = seconds < 1 ? 'Less than 1 second'
    : seconds < 60 ? `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;
  return [
    trigger,
    'Logs fetched',
    rangeText,
    `Import duration · ${duration}`,
  ];
}

function importNotice(details: ImportEmailDetails | LegacyImportEmailDetails): Notice {
  const { failed, counts } = details;
  const topics = [['DNS', counts.dns], ['Network', counts.network], ['HTTP', counts.http]] as [string, number][];
  if (counts.sessions !== undefined) topics.push(['Sessions', counts.sessions]);
  const partial = details.partial || topics.some(([, count]) => count > 0);
  const timing = importEmailTiming(details).map(escapeHtml).join('<br>');
  const totals = noticePanel(`<p style="${label}margin:0 0 9px;">EVENTS SAVED</p>
    <table width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;text-align:left;">
      <thead><tr>${topics.map(([name]) => `<th scope="col" style="padding:0 8px 2px 0;font-size:12px;line-height:17px;text-align:left;color:#535f71;">${name}</th>`).join('')}</tr></thead>
      <tbody><tr>${topics.map(([, value]) => `<td style="padding:0 8px 0 0;font-size:17px;line-height:24px;font-weight:700;color:#1e2735;">${number.format(value)}</td>`).join('')}</tr></tbody>
    </table><p style="${paragraph}margin-top:8px;">${number.format(counts.duplicates)} duplicates skipped</p>`);
  const problems = details.problems.map(problem => `<p style="${paragraph}margin-bottom:9px;">${escapeHtml(problem)}</p>`).join('');
  const notes = details.notes.map(note => `<p style="${paragraph}margin-top:9px;">${escapeHtml(note)}</p>`).join('');
  return {
    title: details.partial ? 'Gateway import partially completed' : failed ? 'Gateway import failed' : 'Gateway import completed', channel: 'Gateway logs',
    status: { text: failed ? (partial ? 'PARTIAL RESULTS SAVED' : 'IMPORT FAILED') : 'IMPORT COMPLETE', tone: failed ? 'error' : 'success' },
    description: [failed ? (partial ? 'Some logs could not be imported. Events already received were saved.' : 'CloudGate did not save any new events in this run.')
      : counts.sessions === undefined ? 'DNS, Network, and HTTP logs are ready to review.' : 'The imported Gateway logs and Network sessions are ready to review.'],
    body: () => `<p style="${paragraph}margin-bottom:14px;">${timing}</p>${totals}${problems ? `<div style="margin-top:16px;"><h2 style="margin:0 0 9px;font-size:16px;line-height:22px;color:#1e2735;">Issues needing attention</h2>${problems}</div>` : ''}${notes}`,
    footer: 'In CloudGate, open Logs → Import history to review this run.',
  };
}

function weeklyNotice(details: GatewayWeekSummary): Notice {
  const period = `${date.format(new Date(details.from))} to ${date.format(new Date(Date.parse(details.to) - 1))} · IST`;
  const categories = details.categories.map(category => {
    const incomplete = category.complete < category.days;
    const destinations = category.destinations.map(entry => `${escapeHtml(entry.value)} (${number.format(entry.count)})`).join(', ');
    return `<div style="padding:12px 0;border-top:1px solid #e5e8ee;">
      <h2 style="margin:0 0 3px;font-size:16px;line-height:22px;color:#1e2735;">${escapeHtml(category.name)}</h2>
      <p style="${paragraph}"><strong style="color:#1e2735;">${number.format(category.total)}</strong> total &nbsp;·&nbsp; <strong style="color:#1e2735;">${number.format(category.blocked)}</strong> blocked</p>
      <p style="margin:3px 0 0;font-size:13px;line-height:19px;color:${incomplete ? '#935010' : '#535f71'};">${incomplete ? '<strong>Incomplete coverage.</strong> ' : ''}${number.format(category.complete)} of ${number.format(category.days)} days imported.</p>
      ${destinations ? `<p style="${paragraph}margin-top:5px;">Top destinations: ${destinations}</p>` : ''}
    </div>`;
  }).join('');
  return {
    title: 'Weekly Gateway insights', channel: 'Gateway logs', status: { text: '7-DAY REPORT', tone: 'neutral' },
    description: [period, 'Totals reflect imported Gateway activity.'], body: () => categories,
    footer: 'In CloudGate, open Logs → Overview to explore traffic by category.',
  };
}

function serviceNotice(details: ServiceEmailDetails): Notice {
  const origin = details.target === 'origin';
  const { recovered } = details;
  const labelText = origin ? 'Application origin' : 'Cloudflare tunnel';
  const when = formatGatewayLogTime(details.checkedAt, true);
  const status = recovered ? 'Passed two consecutive health checks' : 'Failed three consecutive health checks';
  const name = identity(origin ? 'APPLICATION' : 'TUNNEL', details.name);
  const description = origin
    ? (recovered ? 'This published application’s origin is passing CloudGate’s health checks again.' : 'This published application’s origin failed CloudGate’s health checks.')
    : (recovered ? 'Cloudflare reports that this tunnel is healthy again.' : 'Cloudflare reports that this tunnel is down.');
  return {
    title: `${labelText} ${recovered ? 'recovered' : 'down'}`, channel: 'Service monitoring',
    status: { text: recovered ? 'SERVICE RECOVERED' : 'OUTAGE DETECTED', tone: recovered ? 'success' : 'error' },
    description: [description], logoUrl: origin && !recovered ? details.logoUrl : undefined,
    body: logo => noticePanel(`${withLogo(name, logo)}<p style="${paragraph}margin-top:8px;">${status}<br>${when}</p>`),
    footer: recovered ? 'CloudGate continues checking every five minutes.'
      : (origin ? 'Open Applications in CloudGate to review the configured origin.' : 'Open Tunnels in CloudGate to review connector status.'),
  };
}

function detailedNotice(value: string): Notice | undefined {
  try {
    const data = JSON.parse(value) as NotificationEmailDetails | null;
    switch (data?.kind) {
      case 'import': return importNotice(data);
      case 'weekly': return weeklyNotice(data);
      case 'service': return serviceNotice(data);
    }
  } catch {
    // An older or unreadable payload can still be sent using its recorded plain text.
  }
}

export function notificationEmailContent(subject: string, text: string, brand: MailBrand, details?: string | null) {
  const notice = details ? detailedNotice(details) : undefined;
  return compactNotice(brand, notice ?? {
    title: subject, channel: 'Notification',
    body: () => `<p style="${paragraph}">${escapeHtml(text).replace(/\r?\n/g, '<br>')}</p>`,
  }, text);
}
