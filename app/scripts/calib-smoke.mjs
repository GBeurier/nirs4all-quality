// Calibration smoke: opens the demo project, goes to Calibrate, launches the
// selected profile banks, and checks owner results, explicit activation,
// the training chart and persistence across navigation.
import { chromium } from 'playwright-core';

const URL = process.env.SMOKE_URL || 'http://localhost:4399/';
const EXE = process.env.CHROME || '/usr/bin/google-chrome';

const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
let code = 0;
const fail = (m) => { console.error('✗ ' + m); code = 1; };

try {
  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });
  await page.waitForSelector('header img[alt="nirs4all"]', { timeout: 15000 });
  await page.locator('button', { hasText: 'Protéines' }).first().click();
  await page.waitForSelector('[data-step-id="calibrate"]', { timeout: 10000 });
  await page.locator('[data-step-id="calibrate"]').click();
  await page.waitForSelector('text=/Lancer la calibration/', { timeout: 10000 });
  console.log('✓ calibrate screen + variant chooser rendered');

  // count ticked variants in the button label, then launch
  await page.getByRole('button', { name: /Lancer la calibration/ }).click();
  await page.getByText('Profile results', { exact: false }).waitFor({ timeout: 90000 });
  const results = page.locator('table tbody tr');
  const rows = await results.count();
  if (rows === 4) console.log('✓ all four calibration profiles completed');
  else fail(`only ${rows} calibration profiles completed (expected 4)`);
  if (await results.filter({ hasText: 'dag-ml-methods-pls' }).count() === 2) console.log('✓ both owner PLS profiles completed');
  else fail('missing owner PLS profiles');
  if (await results.filter({ hasText: 'dag-ml-methods-ridge' }).count() === 2) console.log('✓ both owner Ridge profiles completed');
  else fail('missing owner Ridge profiles');
  if (await results.locator('button[aria-pressed="true"]').count()) fail('launch implicitly activated a profile');

  const activation = page.getByRole('button', { name: 'Activate PLS + cartesian' });
  await activation.click();
  await page.locator('main svg.recharts-surface').first().waitFor();
  console.log('✓ explicitly activated profile renders its training chart');

  await page.locator('[data-step-id="predict"]').click();
  await page.locator('[data-step-id="calibrate"]').click();
  await page.getByText('Profile results', { exact: false }).waitFor();
  if (await activation.getAttribute('aria-pressed') === 'true') console.log('✓ active profile restored after navigating away and back');
  else fail('active profile was forgotten after navigation');
} catch (e) {
  fail('exception: ' + (e instanceof Error ? e.message : String(e)));
} finally {
  await browser.close();
  console.log(code === 0 ? '\n✅ CALIB smoke PASSED' : '\n❌ CALIB smoke FAILED');
  process.exit(code);
}
