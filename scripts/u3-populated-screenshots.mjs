import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.CLOUDGATE_PLAYWRIGHT || 'playwright-core');

const token = process.env.CLOUDGATE_U3_TOKEN;
if (!token) throw new Error('CLOUDGATE_U3_TOKEN is required');
const out = process.env.CLOUDGATE_SCREENSHOTS_DIR || 'docs/Analytics UI/U3-Screenshots';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CLOUDGATE_BROWSER, headless: true });
try {
  for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
    await page.goto('http://localhost:3001/analytics', { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Network intelligence' }).waitFor();
    for (const view of ['Overview', 'Internet activity', 'Services', 'Family', 'Security', 'Network diagnostics']) {
      await page.getByRole('tab', { name: view, exact: true }).click();
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${out}/analytics-populated-${view.toLowerCase().replaceAll(' ', '-')}-${viewport.width}x${viewport.height}.png`, fullPage: true });
    }
    await page.close();
  }
} finally { await browser.close(); }
