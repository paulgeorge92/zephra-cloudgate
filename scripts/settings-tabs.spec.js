/* eslint-disable @typescript-eslint/no-require-imports -- Run with the maintained Node test runner. */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readSettingsTab, settingsTabUrl } = require('../src/app/settings/settings-tabs');

test('Settings opens supported deep links and falls back to General for invalid tabs', () => {
  for (const tab of ['general', 'cloudflare', 'notifications', 'updates']) assert.equal(readSettingsTab(tab), tab);
  for (const value of [null, '', 'missing', 'toString']) assert.equal(readSettingsTab(value), 'general');
});

test('changing Settings tabs preserves the remaining query parameters and fragment', () => {
  const url = settingsTabUrl('https://cloudgate.example.test/settings?tab=cloudflare&tab=general&source=console#profile', 'updates');
  assert.equal(url.pathname, '/settings');
  assert.deepEqual(url.searchParams.getAll('tab'), ['updates']);
  assert.equal(url.searchParams.get('source'), 'console');
  assert.equal(url.hash, '#profile');
});
