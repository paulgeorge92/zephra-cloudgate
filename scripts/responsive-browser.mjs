// Run after npm run build. Set CLOUDGATE_BROWSER to a Chromium executable
// and CLOUDGATE_PLAYWRIGHT to the path of an installed playwright-core module.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const loadPackage = createRequire(import.meta.url);
const { chromium } = loadPackage(process.env.CLOUDGATE_PLAYWRIGHT || 'playwright-core');

const resourceId = '11111111-2222-4333-8444-555555555555';
const accountId = 'a'.repeat(32);
const now = new Date().toISOString();
const host = 'a-long-published-hostname.example.test';
const name = 'A long CloudGate fixture resource';
const profile = { id: resourceId, cloudflareId: resourceId, name, type: 'warp', isDefault: false, revision: 'fixture',
  settings: { name, enabled: true, precedence: 1000, match: 'identity.email == "alex@example.test"' } };
const admin = { id: 'admin', name, email: 'admin@example.test', role: 'ADMIN', createdAt: now };
const user = { id: resourceId, name, email: 'very.long.fixture.address@example.test', role: 'MEMBER', createdAt: now };
const server = { name, description: 'Responsive test instance' };
const tunnel = { id: resourceId, name, cfTunnelId: resourceId, status: 'CONNECTED', health: 'HEALTHY', routes: ['192.0.2.0/24'] };
const app = { id: resourceId, name, exposureType: 'PUBLIC', destinationType: 'IP', destinationUrl: 'http://192.0.2.10:8080',
  publicUrls: [host], publicUrl: [host], tunnelId: resourceId, createdAt: now, updatedAt: now };
const gatewayRule = { id: resourceId, name, action: 'block', type: 'DNS', precedence: 10, enabled: true, filters: ['dns'],
  traffic: `dns.fqdn == "${host}"`, identity: 'identity.email == "alex@example.test"', revision: 'fixture', updated_at: now };
const accessPolicy = { id: resourceId, name, decision: 'allow', include: [{ email: { email: user.email } }],
  account_id: accountId, created_at: now, updated_at: now };
const list = { id: resourceId, name, type: 'EMAIL', created_at: now, updated_at: now,
  items: [{ value: user.email, description: 'Fixture entry', created_at: now }] };
const posture = { id: resourceId, name, type: 'os_version', match: [{ platform: 'windows' }], input: { version: '10.0.0' } };
const device = { id: resourceId, name, model: 'Fixture laptop', device_type: 'windows', active_registrations: 1, last_seen_at: now,
  tags: { 'long-fixture-tag': 'a-very-long-device-tag-for-smaller-screen-widths' }, user, profile: { id: resourceId, name } };
const bucket = { name: 'fixture-bucket', creation_date: now, storage_class: 'Standard', location: 'ENAM' };
const categories = ['dns', 'network', 'http'];
const logsDevice = { id: resourceId, name: 'Fixture workstation' };
const logsPolicy = { id: resourceId, name: 'Fixture DNS policy' };
const bypassPolicy = { id: '00000001-a424-43fb-b1f1-d3eb35ed7ddd', name: 'Bypass CF API', global: true };
const windowEnds = { dns: '2026-12-07T10:00:00Z', network: '2026-12-07T10:01:00Z', http: '2026-12-07T10:02:00Z' };
const events = {
  dns: { name: host, queryType: 'A', responseCode: 0 },
  network: { hostname: host, destinationIp: '192.0.2.32', destinationPort: 443, detectedProtocol: 'TLS' },
  http: { hostname: host, url: `https://${host}/a-long-fixture-path?example=1`, method: 'GET', status: 200 },
};
function logEvent(category) {
  return { ...events[category], category, id: 'fixture-event', observedAt: now, email: user.email,
    decision: category === 'network' ? 'Bypass' : 'Block',
    policyId: (category === 'network' ? bypassPolicy.id : resourceId).replaceAll('-', ''),
    deviceId: resourceId, country: 'IN' };
}

const fixtures = {
  '/auth/me': admin, '/auth/setup': { access_token: 'fixture', user: admin },
  '/setup/server': server, '/setup/cloudflare': { accountId, email: admin.email, teamName: 'fixture' },
  '/setup/complete': { credentials: { success: true }, account: { success: true }, accountName: name },
  '/cloudflare/account': { accountId }, '/domains': [{ id: resourceId, name: 'example.test' }],
  '/dashboard': { applications: 1, users: 1, tunnels: 1, devices: 1 },
  '/dashboard/storage': [{ label: 'Fixture disk', used: '10', total: '100', usedPercent: 10 }],
  '/dashboard/system': { sampledAt: 1000, platform: 'win32', uptime: 500, cpu: { usage: 34, cores: 4, model: 'Fixture CPU' },
    memory: { total: 1000, used: 500, free: 500, usagePercent: 50 },
    network: { upload: '1 KB/s', download: '2 KB/s', uploadBps: 1024, downloadBps: 2048, interfaceName: 'Ethernet',
      interfaceAddress: { ipv4: '192.0.2.1', ipv6: null } } },
  '/users': [user], '/tunnels': [tunnel],
  [`/tunnels/${resourceId}/detail`]: { ...tunnel, token: 'x'.repeat(300), cfOverview: { account_id: accountId, config_src: 'cloudflare' },
    routes: [{ id: 'route', network: '192.0.2.0/24', tunnel_id: resourceId, created_at: now }],
    config: { ingress: [{ hostname: host, service: app.destinationUrl }, { service: 'http_status:404' }] } },
  '/applications': [app], [`/applications/${resourceId}`]: app,
  '/applications/access-options': [], '/applications/policy-options': [], '/notifications/unread': [],
  '/policies': [accessPolicy], [`/policies/${resourceId}`]: accessPolicy, [`/policies/${resourceId}/apps`]: [],
  '/lists': [list], [`/lists/${resourceId}`]: list, '/firewall/policies': [gatewayRule], [`/firewall/policies/${resourceId}`]: gatewayRule,
  '/firewall/policies/categories': [], '/firewall/policies/virtual_networks': [], '/firewall/policies/ui_options': {},
  '/devices': [device], [`/devices/${resourceId}`]: device, [`/devices/${resourceId}/registrations`]: [],
  '/devices/posture': [posture], [`/devices/posture/${resourceId}`]: { rule: posture, revision: 'fixture' },
  '/device-profiles': { profiles: [profile], errors: [] }, [`/device-profiles/${resourceId}`]: profile,
  [`/device-profiles/${resourceId}/registrations`]: [],
  [`/device-profiles/${resourceId}/routing`]: { mode: 'include', routes: [{ address: '192.0.2.0/24' }],
    fallbackDomains: [{ suffix: 'example.test' }], revision: 'fixture' },
  '/r2': [bucket], '/r2/fixture-bucket': bucket,
  '/r2/fixture-bucket/objects': [{ key: 'fixtures/example.txt', name: 'example.txt', size: 100, last_modified: now, contentType: 'text/plain' }],
  '/logs/import-status': categories.map(category => ({ category, lastSuccessfulFetchAt: now, windowEnd: windowEnds[category] })),
  '/logs/import-history': { runs: [], nextCursor: null },
  '/logs/schedule': { expression: '0 * * * *', source: 'default', nextRunAt: null },
  '/logs/labels': { policies: [logsPolicy, bypassPolicy], devices: [logsDevice] },
  '/logs/totals': { from: now, to: now, categories: categories.map(category => ({ category, total: 1, blocked: 1 })) },
  '/logs/analytics': { from: now, to: now, series: categories.map(category => ({ category, total: 1, buckets: [
    { from: new Date(Date.now() - 3600000).toISOString(), to: now, coverage: 'complete', actions: { Block: 1 } },
  ] })), rankings: [
    { category: 'dns', kind: 'target', entries: [{ value: host, count: 12 }] },
    { category: 'dns', kind: 'device', entries: [{ value: logsDevice.id, count: 9 }] },
    { category: 'dns', kind: 'blockedUser', entries: [{ value: user.email, count: 5 }] },
    { category: 'dns', kind: 'policy', entries: [{ value: logsPolicy.id, count: 4 }] },
  ] },
  '/analytics/overview': { scope: { from: new Date(Date.now() - 7 * 86400000).toISOString(), to: now, timeZone: 'Asia/Kolkata', revision: 'fixture', status: 'published', sourceCoverage: { dns: 'complete', network: 'complete', http: 'complete', sessions: 'complete' }, periodCoverage: [], publishedDays: 7, requestedDays: 7, latestPublishedAt: now, lastImportAt: now, excludedSessionRows: '0', retentionTruncated: false, filters: { userKey: null, deviceKey: null } }, totals: categories.map(dataset => ({ key: 'all', dataset, action: 'Allow', events: '12', blocked: '2', uploadBytes: '1000', downloadBytes: '2000', uploadKnown: '1000', downloadKnown: '2000', activeUsers: 1, activeDevices: 1, lastObservedAt: now })), activeUsers: 1, activeDevices: 1, composition: ['configured', 'other:internet', 'other:private', 'ambiguous:service', 'unknown:service'].map(key => ({ key, dataset: 'sessions', action: 'All', events: '1', blocked: '0', uploadBytes: '1000', downloadBytes: '2000', uploadKnown: '1000', downloadKnown: '2000', activeUsers: 1, activeDevices: 1, lastObservedAt: now })), series: { granularity: 'day', entries: [{ key: now, dataset: 'dns', action: 'All', events: '12', blocked: '2', uploadBytes: '0', downloadBytes: '0', uploadKnown: '0', downloadKnown: '0', activeUsers: 1, activeDevices: 1, lastObservedAt: now }] }, bandwidth: { eligibleSessions: '1', knownUpload: '1000', knownDownload: '2000' }, applicationRankingScope: 'exclusive-other-internet-sessions', protection: [] },
};

async function mockApi(page, mode) {
  if (mode === 'app') await page.addInitScript(() => localStorage.setItem('auth_token', 'fixture'));
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.replace('/api/v1', '');
    const category = url.searchParams.get('category') ?? 'dns';
    let result = fixtures[endpoint] ?? null;
    if (endpoint === '/setup/status') result = { setupComplete: mode !== 'setup', adminExists: mode !== 'setup' };
    if (endpoint === '/logs/events') result = { events: [logEvent(category)], nextCursor: null };
    if (endpoint === '/logs/events/fixture-event') result = { event: logEvent(category), fields: { Query: host } };
    if (endpoint === '/analytics/entities') {
      const dimension = url.searchParams.get('dimension');
      result = dimension === 'user' ? { scope: fixtures['/analytics/overview'].scope, entries: [{ key: 'cf-user:' + resourceId, label: user.email, email: user.email }], directory: [{ id: resourceId, name: user.name, email: user.email, displayName: user.name, observedIdentityKeys: ['cf-user:' + resourceId] }] }
        : dimension === 'device' ? { scope: fixtures['/analytics/overview'].scope, entries: [{ key: 'cf-device:' + resourceId, label: device.name }], inventory: [{ id: resourceId, key: 'cf-device:' + resourceId, name: device.name, label: device.name, observed: true }] }
          : { scope: fixtures['/analytics/overview'].scope, entries: [{ key: 'app:' + resourceId, label: app.name, applicationId: resourceId }], configured: [{ id: resourceId, name: app.name, publicUrl: host, destinationUrl: app.destinationUrl }] };
    }
    if (endpoint === '/analytics/internet') result = { scope: fixtures['/analytics/overview'].scope, bandwidth: { uploadBytes: '1000', downloadBytes: '2000' }, series: fixtures['/analytics/overview'].series.entries, rankings: [] };
    if (endpoint === '/analytics/security') result = { scope: fixtures['/analytics/overview'].scope, totals: [], affectedDevices: 1, protection: [], rankings: [] };
    if (endpoint === '/analytics/diagnostics') result = { scope: fixtures['/analytics/overview'].scope, measurements: [], rankings: [] };
    if (endpoint === '/analytics/overview') result = { ...fixtures['/analytics/overview'], scope: process.env.CLOUDGATE_ANALYTICS_UNAVAILABLE ? { ...fixtures['/analytics/overview'].scope, status: 'unavailable', publishedDays: 0 } : fixtures['/analytics/overview'].scope, rankings: [
      { dimension: 'user', dataset: 'sessions', metric: 'bytes', entries: [{ key: 'cf-user:' + resourceId, label: user.email, events: '1', blocked: '0', uploadBytes: '1000', downloadBytes: '2000', uploadKnown: '1000', downloadKnown: '2000', activeUsers: 1, activeDevices: 1, lastObservedAt: now }], totalRows: 1, denominator: {}, nextCursor: null },
      { dimension: 'device', dataset: 'sessions', metric: 'bytes', entries: [{ key: 'cf-device:' + resourceId, label: device.name, events: '1', blocked: '0', uploadBytes: '1000', downloadBytes: '2000', uploadKnown: '1000', downloadKnown: '2000', activeUsers: 1, activeDevices: 1, lastObservedAt: now }], totalRows: 1, denominator: {}, nextCursor: null },
      { dimension: 'internetApplication', dataset: 'sessions', metric: 'bytes', entries: [], totalRows: 0, denominator: {}, nextCursor: null },
      { dimension: 'service', dataset: 'sessions', metric: 'bytes', entries: [{ key: 'app:' + resourceId, label: app.name, applicationId: resourceId, events: '1', blocked: '0', uploadBytes: '1000', downloadBytes: '2000', uploadKnown: '1000', downloadKnown: '2000', activeUsers: 1, activeDevices: 1, lastObservedAt: now }], totalRows: 1, denominator: {}, nextCursor: null },
    ] };
    if (endpoint.startsWith('/analytics/details/')) result = { scope: fixtures['/analytics/overview'].scope, kind: 'user', key: resourceId, label: user.name, totals: [], rankings: [], measurements: [], logDrilldown: null };
    if (endpoint === '/logs/export') return route.fulfill({ contentType: 'text/csv', body: 'Action\r\nBypass\r\n' });
    const result_info = endpoint === '/users' ? { page: 1, per_page: 10, total_count: 20, total_pages: 2, count: 1 } : undefined;
    return route.fulfill({ json: { success: true, result, result_info } });
  });
}

async function reportOverflow(page, label, failures) {
  const overflow = await page.evaluate(() => {
    const root = document.querySelector('main') ?? document.body;
    if (root.scrollWidth <= root.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1) return null;
    const { right } = root.getBoundingClientRect();
    const elements = [...root.querySelectorAll('*')].filter(element => {
      const box = element.getBoundingClientRect();
      if (box.right <= right + 1 || !box.width || !box.height) return false;
      let parent = element.parentElement;
      while (parent && parent !== root) {
        if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(parent).overflowX) &&
          parent.getBoundingClientRect().right <= right + 1) return false;
        parent = parent.parentElement;
      }
      return true;
    });
    return { available: root.clientWidth, content: root.scrollWidth, document: document.documentElement.scrollWidth,
      elements: elements.slice(0, 6).map(element => [element.tagName, element.getAttribute('class'), element.textContent.trim().slice(0, 55)]) };
  });
  if (overflow) failures.push(label + ' ' + JSON.stringify(overflow));
}

const routes = [
  ['/dashboard'], ['/users'], ['/tunnels'], [`/tunnels/${resourceId}`, name], ['/applications'],
  [`/applications/${resourceId}`, name], ['/devices'], [`/devices/${resourceId}`, name], ['/devices/posture'],
  [`/devices/posture/${resourceId}`, name], ['/devices/profiles'], ['/devices/profiles/new'],
  [`/devices/profiles/${resourceId}`, name], [`/devices/profiles/${resourceId}/edit`, 'Edit ' + name],
  ['/firewall'], ['/firewall/create'], [`/firewall/${resourceId}`, name], [`/firewall/${resourceId}/edit`, 'Edit'],
  [`/firewall/${resourceId}/clone`, 'Clone'], ['/lists'], ['/lists/create'], [`/lists/${resourceId}`, name],
  ['/policies'], ['/policies/create'], [`/policies/${resourceId}`, name], [`/policies/${resourceId}/edit`, 'Edit Access Policy'],
  ['/buckets'], ['/buckets/fixture-bucket', bucket.name], ['/logs'], ['/analytics', 'Network intelligence'], ['/settings'],
];

async function checkRoutes(browser, base, failures, viewport) {
  const page = await browser.newPage({ viewport });
  let current = '';
  page.on('pageerror', error => failures.push(`${viewport.width} ${current}: ${error.message}`));
  page.on('requestfailed', request => {
    if (request.resourceType() === 'stylesheet') failures.push(`${current}: stylesheet request failed`);
  });
  try {
    await mockApi(page, 'app');
    for (const [route, heading] of routes) {
      if (process.env.CLOUDGATE_README_SCREENSHOTS_DIR && ![
        '/dashboard', '/users', '/tunnels', '/applications', '/devices', '/firewall',
        '/firewall/create', '/policies/create', '/lists', '/buckets',
        '/buckets/fixture-bucket', '/logs',
      ].includes(route)) continue;
      current = route;
      try {
        const response = await page.goto(base + route);
        assert.equal(response.status(), 200);
        const title = heading ? page.locator('main h1').filter({ hasText: heading }) : page.locator('main h1');
        await title.first().waitFor({ timeout: 7000 });
        assert.equal(new URL(page.url()).pathname, route);
        await page.waitForLoadState('networkidle', { timeout: 15000 });
        if (process.env.CLOUDGATE_README_SCREENSHOTS_DIR && viewport.width === 1440) {
          const captures = new Map([
            ['/dashboard', 'dashboard'], ['/users', 'users'], ['/tunnels', 'tunnels'],
            ['/applications', 'applications'], ['/devices', 'devices'], ['/firewall', 'firewall'],
            ['/firewall/create', 'create-firewall'], ['/policies/create', 'create-policy'],
            ['/lists', 'reusable-lists'], ['/buckets', 'r2-storage'],
            ['/buckets/fixture-bucket', 'r2-bucket'], ['/logs', 'logs'], ['/analytics', 'analytics'],
          ]);
          const filename = captures.get(route);
          if (filename) {
            await mkdir(process.env.CLOUDGATE_README_SCREENSHOTS_DIR, { recursive: true });
            await page.screenshot({ path: path.join(process.env.CLOUDGATE_README_SCREENSHOTS_DIR, `${filename}.png`), fullPage: false });
          }
          if (route === '/applications') {
            await page.getByRole('button', { name: 'Add Application' }).click();
            await page.screenshot({ path: path.join(process.env.CLOUDGATE_README_SCREENSHOTS_DIR, 'create-application.png'), fullPage: false });
          }
          continue;
        }
        if (route === '/analytics' && process.env.CLOUDGATE_SCREENSHOTS_DIR) {
          await mkdir(process.env.CLOUDGATE_SCREENSHOTS_DIR, { recursive: true });
          await page.screenshot({ path: path.join(process.env.CLOUDGATE_SCREENSHOTS_DIR, `analytics-${viewport.width}x${viewport.height}.png`), fullPage: true });
        }
        await reportOverflow(page, `${viewport.width} ${route}`, failures);
        assert.equal(await page.getByRole('button', { name: 'Open navigation' }).isVisible(), viewport.width < 768);
        assert.equal(await page.getByRole('navigation', { name: 'Main navigation' }).isVisible(), viewport.width >= 768);
      } catch (error) {
        failures.push(`${viewport.width} ${route}: ${error.message.split('\n')[0]}`);
      }
    }
  } finally {
    await page.close();
  }
}

async function checkReady(page, selector) {
  await selector.waitFor({ timeout: 7000 });
  await page.waitForLoadState('networkidle', { timeout: 7000 });
}

function logRequest(page, endpoint, values) {
  return page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/v1/logs/' + endpoint &&
      Object.entries(values).every(([key, value]) => url.searchParams.get(key) === value);
  }, { timeout: 10000 });
}

async function checkLogFilters(page, base, failures) {
  await page.goto(base + '/logs');
  const dns = page.getByRole('tab', { name: 'DNS', exact: true });
  const drilldowns = [
    [host, { target: host, actions: null }],
    [logsDevice.name, { deviceId: logsDevice.id, actions: null, target: null }],
    [user.email, { email: user.email, actions: 'Block', deviceId: null }],
    [logsPolicy.name, { policyId: logsPolicy.id, actions: 'Block', email: null }],
  ];
  const rankingFilter = page.getByRole('group', { name: 'Active ranking filter' });
  for (const [label, params] of drilldowns) {
    const request = logRequest(page, 'events', { category: 'dns', ...params });
    await page.getByRole('button', { name: `Filter DNS events by ${label},`, exact: false }).tap();
    await request;
    await rankingFilter.getByText(label, { exact: false }).waitFor();
    assert.equal(await dns.getAttribute('aria-selected'), 'true');
  }
  const filteredExport = logRequest(page, 'export', { category: 'dns', policyId: logsPolicy.id, actions: 'Block' });
  await page.getByRole('button', { name: 'Export CSV' }).tap();
  await filteredExport;
  const clear = logRequest(page, 'events', { category: 'dns', policyId: null, actions: null });
  await rankingFilter.getByRole('button', { name: 'Clear ranking filter' }).tap();
  await clear;
  assert.equal(await rankingFilter.count(), 0);

  await page.getByRole('button', { name: 'Filters', exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: 'Traffic filters' });
  for (const [label, value, search] of [
    ['User', `${name} · ${user.email}`, 'very.long'],
    ['Device', logsDevice.name, 'workstation'],
    ['Policy', logsPolicy.name, 'dns policy'],
  ]) {
    await dialog.getByLabel(label, { exact: true }).tap();
    await page.getByPlaceholder(`Search ${label.toLowerCase()}`).fill(search);
    await page.getByRole('option', { name: value, exact: true }).tap();
  }
  await dialog.getByRole('combobox', { name: 'Actions' }).tap();
  await page.getByRole('option', { name: 'Block', exact: true }).tap();
  await page.getByRole('option', { name: 'Bypass', exact: true }).tap();
  await page.keyboard.press('Escape');
  const selected = logRequest(page, 'events', {
    category: 'dns', actions: 'Block,Bypass', email: user.email, deviceId: logsDevice.id, policyId: logsPolicy.id,
  });
  await dialog.getByRole('button', { name: 'Apply filters' }).tap();
  await selected;
  await reportOverflow(page, '320 Logs / Applied filters', failures);
}

async function checkActions(browser, base, failures) {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true });
  page.setDefaultTimeout(7000);
  try {
    await mockApi(page, 'app');
    await page.goto(base + '/dashboard');
    const trigger = page.getByRole('button', { name: 'Open navigation' });
    await trigger.tap();
    const menu = page.getByRole('dialog', { name: 'Navigation' });
    await menu.getByRole('link', { name: 'Settings' }).tap();
    await checkReady(page, page.getByRole('heading', { name: 'Settings', exact: true }));
    assert.equal(await menu.count(), 0, 'Choosing a destination closes the menu');
    for (const tab of ['Cloudflare', 'Notifications', 'Updates', 'General']) {
      await page.getByRole('tab', { name: tab, exact: true }).tap();
      await checkReady(page, page.locator('[role="tabpanel"]:not([inert])'));
      await reportOverflow(page, `320 Settings / ${tab}`, failures);
    }
    await trigger.tap();
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open navigation');
    await trigger.tap();
    await page.setViewportSize({ width: 768, height: 1024 });
    await menu.waitFor({ state: 'hidden' });

    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(base + '/users');
    const usersTable = page.getByRole('region', { name: 'Users table' });
    await checkReady(page, usersTable.getByText(user.email, { exact: true }));
    assert.equal(await usersTable.evaluate(table => table.scrollWidth > table.clientWidth), true);
    await usersTable.getByRole('button', { name: 'Delete ' + name }).tap();
    const review = page.getByRole('dialog', { name: 'Review User Deletion' });
    await review.getByRole('button', { name: 'Cancel' }).tap();

    await page.goto(base + '/tunnels/' + resourceId);
    await page.getByRole('button', { name: 'CIDR Routes' }).tap();
    await checkReady(page, page.getByRole('region', { name: 'CIDR routes table' }));
    await reportOverflow(page, '320 Tunnel / CIDR Routes', failures);
    await page.getByRole('button', { name: 'Published Apps' }).tap();
    await checkReady(page, page.getByRole('button', { name: 'Edit ' + host }));
    await reportOverflow(page, '320 Tunnel / Published Apps', failures);

    await page.goto(base + '/logs');
    for (const category of categories) {
      await page.getByRole('tab', { name: new RegExp('^' + category + '$', 'i') }).tap();
      await checkReady(page, page.getByRole('button', { name: /^View event at / }));
      const lastWindow = page.getByText('Last refresh', { exact: true }).locator('..').locator('time');
      assert.equal(await lastWindow.getAttribute('datetime'), windowEnds[category]);
      await reportOverflow(page, `320 Logs / ${category}`, failures);
      if (category === 'network') {
        const row = page.getByRole('region', { name: 'Network event table' });
        await row.getByText('Bypass CF API', { exact: true }).waitFor();
        assert.equal(await row.getByText('Bypass', { exact: true }).locator('span[aria-hidden="true"]')
          .evaluate(dot => getComputedStyle(dot).backgroundColor), 'rgb(245, 158, 11)');
      }
      if (category === 'dns') {
        const policyLink = page.getByRole('region', { name: 'DNS event table' })
          .getByRole('link', { name: logsPolicy.name, exact: true });
        assert.equal(await policyLink.getAttribute('href'), '/firewall/' + logsPolicy.id);
      }
      await page.getByRole('button', { name: /^View event at / }).tap();
      const eventDetail = page.getByRole('dialog');
      await eventDetail.getByRole('button', { name: 'Close event details' }).tap();
    }
    await checkLogFilters(page, base, failures);

    await page.setViewportSize({ width: 568, height: 320 });
    await page.goto(base + '/applications');
    await page.getByRole('button', { name: 'Add Application' }).tap();
    const wizard = page.getByRole('dialog', { name: 'Add Application' });
    const rectangle = await wizard.boundingBox();
    assert.ok(rectangle.y >= 0 && rectangle.y + rectangle.height <= 320, 'The wizard fits a short landscape screen');
    await wizard.getByPlaceholder('e.g. Nextcloud').fill('Fixture app');
    await wizard.getByRole('button', { name: 'IP Address', exact: true }).tap();
    await wizard.getByRole('combobox', { name: 'Origin protocol' }).tap();
    await page.getByRole('option', { name: 'https://', exact: true }).tap();
    await wizard.getByRole('textbox', { name: 'Origin IP address' }).fill('192.0.2.10');
    await wizard.getByRole('spinbutton', { name: 'Origin port' }).fill('8443');
    await wizard.getByRole('button', { name: 'Continue' }).tap();
    assert.equal(await wizard.locator('[aria-current="step"]').textContent(), '2. Exposure & Domain');
    await wizard.getByRole('button', { name: 'Close' }).tap();
  } finally {
    await page.close();
  }
}

async function checkOnboarding(browser, base, failures) {
  const viewport = { width: 320, height: 480 };
  const login = await browser.newPage({ viewport });
  try {
    await mockApi(login, 'login');
    await login.goto(base + '/login');
    await checkReady(login, login.getByRole('button', { name: 'Sign In' }));
    await reportOverflow(login, '320 Login', failures);
  } finally {
    await login.close();
  }

  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(7000);
  try {
    await mockApi(page, 'setup');
    await page.goto(base);
    for (let step = 1; step <= 8; step++) {
      await checkReady(page, page.getByRole('heading', { level: 1, name: new RegExp('^' + step + '/8') }));
      await reportOverflow(page, `320 Setup step ${step}`, failures);
      if (step === 1) {
        await page.getByPlaceholder('John Doe').fill('Fixture Admin');
        await page.getByPlaceholder('admin@example.com').fill(admin.email);
        for (const input of await page.locator('input[type=password]').all()) await input.fill('Fixture-Password1!');
      } else if (step === 2) {
        await page.getByPlaceholder('e.g. 1a2b3c4d5e...').fill(accountId);
      } else if (step === 3) {
        await page.getByPlaceholder('email@example.com').fill(admin.email);
        await page.locator('input[type=password]').fill('fixture');
      } else if (step === 4) {
        await page.getByPlaceholder('my-awesome-team').fill('fixture');
      } else if (step === 5) {
        await page.getByPlaceholder('e.g. Zephra Nexus').fill(name);
      }
      if (step < 8) await page.getByRole('button', { name: step === 7 ? 'Verify Now' : 'Next', exact: true }).click();
    }
    assert.equal(await page.getByRole('button', { name: 'Go to Dashboard' }).isVisible(), true);
  } finally {
    await page.close();
  }
}

async function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const temporaryRoot = path.resolve(tmpdir());
  const temp = await mkdtemp(path.join(temporaryRoot, 'cloudgate-responsive-'));
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const options = { cwd: root, windowsHide: true, env: {
    ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port),
    DATABASE_URL: 'file:' + path.join(temp, 'fixture.db'), UPLOADS_DIR: path.join(temp, 'uploads'),
    JWT_SECRET: randomBytes(32).toString('hex'), ENCRYPTION_KEY: randomBytes(16).toString('hex'),
  } };
  let service;
  let browser;
  let output = '';
  try {
    const database = spawnSync(process.execPath, ['scripts/init-sqlite.js'], { ...options, stdio: 'inherit' });
    assert.equal(database.status, 0);
    const appProcess = spawn(process.execPath, ['dist-server/server/index.js'], { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    service = { appProcess, closed: once(appProcess, 'close') };
    appProcess.stdout.on('data', chunk => { output += chunk; });
    appProcess.stderr.on('data', chunk => { output += chunk; });
    const deadline = Date.now() + 60000;
    while (!(await fetch(base + '/api/v1/setup/status', { signal: AbortSignal.timeout(1000) }).catch(() => null))?.ok) {
      assert.ok(appProcess.exitCode === null && Date.now() < deadline, 'CloudGate did not start');
      await delay(200);
    }
    browser = await chromium.launch({ executablePath: process.env.CLOUDGATE_BROWSER, headless: true });
    const failures = [];
    const viewports = process.env.CLOUDGATE_README_SCREENSHOTS_DIR ? [{ width: 1440, height: 900 }] : [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 768, height: 1024 },
      { width: 1024, height: 768 }, { width: 1440, height: 900 }];
    await Promise.all(viewports.map(viewport => checkRoutes(browser, base, failures, viewport)));
    for (const check of (process.env.CLOUDGATE_README_SCREENSHOTS_DIR ? [] : [checkActions, checkOnboarding])) {
      try {
        await check(browser, base, failures);
      } catch (error) {
        failures.push(error.stack);
      }
    }
    assert.equal(failures.length, 0, failures.sort().join('\n'));
    if (process.env.CLOUDGATE_README_SCREENSHOTS_DIR) {
      console.log(`Captured CloudGate module screens at ${viewports[0].width} pixels.`);
    } else {
      console.log(`Verified ${routes.length} management routes at ${viewports.map(viewport => viewport.width).join(', ')} pixels.`);
      console.log('Verified mobile login, onboarding, touch navigation, Settings tabs, tables, event drawers, and a short landscape dialog.');
      console.log('Verified Gateway refresh times, policy names, amber Bypass, ranking drill-downs, searchable filters, and CSV filter parity.');
    }
  } catch (error) {
    if (!browser) console.error(output);
    throw error;
  } finally {
    await browser?.close();
    if (service) {
      service.appProcess.kill();
      await service.closed;
    }
    if (path.dirname(path.resolve(temp)) === temporaryRoot) await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
