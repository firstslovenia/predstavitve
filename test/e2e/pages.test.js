// Browser smoke tests (Playwright, dev dependency only): every page loads without console errors, the SL / EN switch,
// the Nova runda wizard, the SQL link only for admins. Runs in Chromium and Firefox (E2E_BROWSERS=chromium,firefox).
// A browser that is not installed is skipped locally and fails in CI (env CI set).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, seedRound, startServer } from '../helpers.js';

let playwright;
try { playwright = await import('playwright'); } catch { /* not installed: every test is skipped */ }

const BROWSERS = (process.env.E2E_BROWSERS || 'chromium,firefox').split(',').map(s => s.trim()).filter(Boolean);
const PAGES = ['termini', 'minili', 'predstavitve', 'urnik', 'manjkam', 'dijak', 'opravicevanje', 'profesor', 'manjkajoca',
  'checklist', 'emaili', 'dijaki', 'nastavitve', 'sql',
  'nastavitve/cas', 'nastavitve/oddelki', 'nastavitve/profesorji', 'nastavitve/podpis', 'nastavitve/discord'];
const auth = user => ({ Authorization: 'Basic ' + Buffer.from(`${user}:secret`).toString('base64') });

let srv;
before(async () => {
  srv = await startServer();
  const { api } = srv;
  const { days } = await seedRound(api);
  await api.ok('PUT', '/api/classes/R1A/options/0', { day_id: days[2].id, period: 3, room: '101', subject: 'MAT', teacher: 'Ana Novak' });
  await api.ok('PATCH', '/api/classes/R1A', { chosen_option: 0 });
  await api.ok('PATCH', `/api/students/Dijak%20Ena/hours/${days[2].id}/3`, { subject: 'FIZ', teacher: 'Cvetka Zupan' });
  await api.ok('PATCH', `/api/students/Dijak%20Ena/hours/${days[2].id}/3`, { jaka: 1, willing: true });
});
after(() => srv?.stop());

for (const name of BROWSERS) {
  describe(name, () => {
    let browser, skip = !playwright && 'playwright is not installed (npm install)';
    before(async () => {
      if (skip) return;
      try { browser = await playwright[name].launch(); }
      catch (e) {
        if (process.env.CI) throw e;
        skip = `${name} is not installed (npx playwright install ${name}): ${e.message.split('\n')[0]}`;
      }
    });
    after(() => browser?.close());

    // A tab as `user` (null = no login) that records console errors and page errors
    async function open(user = ADMIN) {
      const context = await browser.newContext({ extraHTTPHeaders: user ? auth(user) : {} });
      const page = await context.newPage();
      const errors = [];
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
      return { context, page, errors };
    }
    // Go to #hash and wait until the page has rendered (no "Nalagam…" left)
    async function go(page, hash) {
      await page.goto(`${srv.url}/#${hash}`);
      await page.waitForFunction(() => {
        const app = document.getElementById('app');
        return app && app.textContent.trim() && !/^(Nalagam…|Loading…)$/.test(app.textContent.trim());
      });
      await page.waitForLoadState('networkidle');
    }

    test('every page loads without console errors', async t => {
      if (skip) return t.skip(skip);
      const { context, page, errors } = await open();
      try {
        for (const hash of PAGES) {
          await go(page, hash);
          const text = await page.locator('#app').innerText();
          assert.doesNotMatch(text, /^Napaka: /m, `#${hash} shows an error`);
          assert.deepEqual(errors, [], `#${hash}`);
        }
      } finally { await context.close(); }
    });

    test('SL / EN switch translates the page and is kept', async t => {
      if (skip) return t.skip(skip);
      const { context, page, errors } = await open();
      try {
        await go(page, 'termini');
        assert.equal(await page.locator('nav a[href="#nastavitve"]').innerText(), 'Nastavitve');
        await Promise.all([page.waitForEvent('load'), page.selectOption('#lang', 'en')]);
        await page.waitForFunction(() => document.querySelector('nav a[href="#nastavitve"]')?.textContent === 'Settings');
        assert.equal(await page.locator('nav a[href="#termini"]').innerText(), 'Slots');
        // still English after a reload, on another page too
        await go(page, 'nastavitve');
        assert.equal(await page.locator('nav a[href="#nastavitve"]').innerText(), 'Settings');
        await page.getByRole('button', { name: 'New round …' }).waitFor();
        await Promise.all([page.waitForEvent('load'), page.selectOption('#lang', 'sl')]);
        await page.waitForFunction(() => document.querySelector('nav a[href="#nastavitve"]')?.textContent === 'Nastavitve');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test('Nova runda wizard creates a round with the chosen days', async t => {
      if (skip) return t.skip(skip);
      const { context, page, errors } = await open();
      const roundName = `E2E ${name}`;
      try {
        await go(page, 'nastavitve');
        await page.getByRole('button', { name: 'Nova runda …' }).click();
        // 1 name
        await page.getByLabel('Ime nove runde').fill(roundName);
        await page.getByRole('button', { name: 'Naprej →' }).click();
        // 2 period: two weeks, untick one day
        await page.getByLabel('Začetek').fill('2027-03-01');
        await page.getByLabel('Začetek').dispatchEvent('change');
        await page.getByLabel('Konec').fill('2027-03-12');
        await page.getByLabel('Konec').dispatchEvent('change');
        const days = page.locator('.wizard-days input[type=checkbox]');
        await days.first().waitFor();
        assert.equal(await days.count(), 10);
        await days.nth(2).uncheck();
        await page.getByText('9 dni predstavitev').waitFor();
        await page.getByRole('button', { name: 'Naprej →' }).click();
        // 3 what to copy: also the students
        await page.getByLabel(/^Dijaki \(3\)/).check();
        await page.getByRole('button', { name: 'Naprej →' }).click();
        // 4 review
        await page.locator('.wizard-review').getByText(roundName).waitFor();
        await page.getByRole('button', { name: 'Ustvari rundo' }).click();
        await page.locator('#round').locator('option', { hasText: roundName }).waitFor({ state: 'attached' });

        const round = (await srv.api.ok('GET', '/api/rounds')).find(r => r.name === roundName);
        assert.ok(round, 'the round exists');
        const meta = await srv.api.ok('GET', '/api/meta', undefined, { round: round.id });
        assert.equal(meta.days.length, 9);
        assert.equal(meta.days.some(d => d.date === '2027-03-03'), false, 'the unticked day is left out');
        assert.equal((await srv.api.ok('GET', '/api/students', undefined, { round: round.id })).length, 3);
        // the new round is the one the header shows now
        assert.equal(await page.locator('#round option:checked').innerText(), roundName);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test('SQL link and page only for admins', async t => {
      if (skip) return t.skip(skip);
      const { context, page, errors } = await open(null);
      try {
        await go(page, 'termini');
        await page.waitForFunction(() => document.querySelector('nav a[href="#sql"]')?.hidden === true);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
      const admin = await open();
      try {
        await go(admin.page, 'termini');
        assert.equal(await admin.page.locator('nav a[href="#sql"]').isVisible(), true);
      } finally { await admin.context.close(); }
    });
  });
}
