import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notificationEmailContent, smtpTestContent, type NotificationEmailDetails } from './notification-email';

const brand = { name: 'Office & Co' };
const at = '2026-12-08T11:20:00.000Z';
const text = 'Original plain-text notification.';

function render(details: NotificationEmailDetails) {
  return notificationEmailContent('Notification subject', text, brand, JSON.stringify(details));
}

test('renders SMTP confirmation and Gateway import outcomes using Compact Notice', async () => {
  const smtp = await smtpTestContent('admin&ops@example.test', brand);
  assert.match(smtp.html!, /SMTP test succeeded/);
  assert.match(smtp.html!, /Office &amp; Co/);
  assert.match(smtp.html!, /admin&amp;ops@example.test/);
  assert.match(smtp.text!, /using the SMTP settings you tested/);

  for (const failed of [false, true]) {
    const message = await render({
      kind: 'import', trigger: 'manual', failed, durationMs: 42_000,
      eventRange: { from: '2026-12-07T11:21:00.000Z', to: at },
      counts: { dns: 123, network: 45, http: 6, duplicates: 8 },
      problems: failed ? ['DNS window will retry.', 'HTTP window was skipped. Provider returned <incomplete>.'] : [], notes: [],
    });
    assert.match(message.html!, failed ? /Gateway import failed/ : /Gateway import completed/);
    assert.match(message.html!, /Manual import/);
    assert.match(message.html!, /Logs fetched<br>7 Dec 2026,? 16:51:00 IST to 8 Dec 2026,? 16:50:00 IST/);
    assert.match(message.html!, /Import duration · 42 seconds/);
    assert.doesNotMatch(message.html!, /Started |Finished /);
    assert.match(message.html!, /123<\/td>/);
    assert.match(message.html!, /8 duplicates skipped/);
    assert.equal(message.text, text);
    if (failed) assert.match(message.html!, /will retry.[\s\S]+was skipped.[\s\S]+&lt;incomplete&gt;/);
    else assert.doesNotMatch(message.html!, /Issues needing attention/);
  }
});

test('distinguishes empty imports from missing timestamps and preserves previously queued import details', async () => {
  const summary = { kind: 'import' as const, trigger: 'scheduled' as const, failed: false,
    counts: { dns: 0, network: 0, http: 0, duplicates: 0 }, problems: [], notes: [] };
  const empty = await render({ ...summary, eventRange: null, durationMs: 450 });
  assert.match(empty.html!, /No log events returned/);
  assert.match(empty.html!, /Import duration · Less than 1 second/);
  const unavailable = await render({ ...summary, failed: true, eventRange: 'unavailable', durationMs: 64_000 });
  assert.match(unavailable.html!, /Event timestamps unavailable/);
  assert.match(unavailable.html!, /Import duration · 1 min 4 sec/);
  const pending = await render({ ...summary, startedAt: at, finishedAt: at });
  assert.match(pending.html!, /Started .*16:50:00 IST<br>Finished .*16:50:00 IST/);
  assert.equal(pending.text, text);
});

test('renders the weekly IST range, blocked events, coverage and escaped destinations', async () => {
  const message = await render({
    kind: 'weekly', from: '2026-11-29T18:30:00.000Z', to: '2026-12-06T18:30:00.000Z',
    categories: [{ name: 'DNS queries', total: 123, blocked: 2, complete: 5, days: 7, destinations: [{ value: 'docs<west>.example.test', count: 4 }] }],
  });
  assert.match(message.html!, /30 Nov 2026 to 6 Dec 2026/);
  assert.match(message.html!, /123<\/strong> total/);
  assert.match(message.html!, /2<\/strong> blocked/);
  assert.match(message.html!, /Incomplete coverage.<\/strong> 5 of 7 days imported/);
  assert.match(message.html!, /docs&lt;west&gt;.example.test \(4\)/);
  assert.equal(message.text, text);
});

test('renders origin and tunnel alerts and includes app art only for an origin outage', async () => {
  for (const target of ['origin', 'tunnel'] as const) {
    for (const recovered of [false, true]) {
      const message = await render({
        kind: 'service', target, recovered, name: 'Service <West>', checkedAt: at, logoUrl: '/logo.png',
      });
      const expectedHeading = `${target === 'origin' ? 'Application origin' : 'Cloudflare tunnel'} ${recovered ? 'recovered' : 'down'}`;
      assert.ok(message.html?.includes(expectedHeading));
      assert.match(message.html!, /Service &lt;West&gt;/);
      assert.match(message.html!, recovered ? /Passed two consecutive health checks/ : /Failed three consecutive health checks/);
      assert.equal(message.attachments?.length, target === 'origin' && !recovered ? 1 : 0);
      assert.equal(message.text, text);
    }
  }
});

test('preserves pending notifications with missing or invalid template details', async () => {
  for (const details of [null, '{', '{"kind":"service","checkedAt":"invalid"}']) {
    const text = 'Older <message>\nOriginal next line';
    const message = await notificationEmailContent('Older subject', text, brand, details);
    assert.equal(message.text, text);
    assert.match(message.html!, /Older &lt;message&gt;<br>Original next line/);
  }
});
