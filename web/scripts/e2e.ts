// `npm run e2e`: the built page in Chromium against the fake API (scripts/fake-api.ts), going through what the owner
// does. Each flow checks the requests the page sent (method, path, body, content type) and what it shows after, so a
// wrong route, method or body fails here even where the unit tests mock the API.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { type Browser, chromium, type Page } from 'playwright';

// Node runs this file as it is, and tsc refuses a '.ts' import path here: the module is loaded by its URL, typed by name.
const { SETUP_SHA, startFakeApi } = (await import(new URL('./fake-api.ts', import.meta.url).href)) as typeof import('./fake-api');
type FakeApi = Awaited<ReturnType<typeof startFakeApi>>;

const DIST = join(resolve(import.meta.dirname, '..'), 'dist');
const JSON_TYPE = 'application/json';
const WAIT = { timeout: 10_000 };

let browser: Browser;
let api: FakeApi;
let page: Page;

before(async () => {
  // Chromium cannot nest its own sandbox inside the factory's agent sandbox.
  browser = await chromium.launch({ args: process.env.PW_CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
});
after(() => browser.close());

beforeEach(async () => {
  api = await startFakeApi({ dist: DIST });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
});
afterEach(async () => {
  await page.context().close();
  await api.close();
});

/** Opens a screen of the page, never waiting for the network to idle: the live stream stays open. */
async function open(hash: string) {
  await page.goto(`${api.base}/${hash}`, { waitUntil: 'load' });
}

/** The writes the fake API got, in order, without the reads. */
const writes = () => api.requests.filter((r) => r.method !== 'GET').map(({ method, path, body, contentType }) => ({ method, path, body, contentType }));
/** The paths of the reads the fake API got, with their query. */
const reads = () => api.requests.filter((r) => r.method === 'GET').map((r) => r.path + r.query);

const toast = (text: string) => page.locator('.toast', { hasText: text }).waitFor(WAIT);
const card = (label: string) => page.locator(`article[aria-label="${label}"]`);
const nav = (label: string) => page.locator('.nav a', { hasText: label });

test('the nav reaches Live, Inbox, History, Stats and Settings, and each shows its data', async () => {
  await open('#/live');
  await page.locator('h1', { hasText: 'Keep the scores when the page reloads' }).waitFor(WAIT);

  await nav('Inbox').click();
  await card('#401 stopped').waitFor(WAIT);
  assert.equal(await page.locator('article.ic').count(), 4);

  await nav('History').click();
  await page.locator('tbody tr', { hasText: 'Sort players by score' }).first().waitFor(WAIT);
  // #207's two runs, #198's, and one for each of the 77 past issues behind Stats.
  assert.equal(await page.locator('tbody tr').count(), 80);

  await nav('Stats').click();
  await page.locator('.tile').first().waitFor(WAIT);
  assert.match(await page.locator('h1').textContent() ?? '', /Stats/);

  await nav('Settings').click();
  await page.locator('#set-sessionIdleMin').waitFor(WAIT);
  assert.equal(await page.locator('#set-sessionIdleMin').inputValue(), '25');
  await page.getByText('http://127.0.0.1:7777/').first().waitFor(WAIT);

  const got = reads();
  for (const path of ['/api/inbox', '/api/history', '/api/stats?days=30', '/api/settings', '/api/access']) {
    assert.ok(got.includes(path), `the page should read ${path}; it read ${got.join(', ')}`);
  }
  assert.deepEqual(writes(), []);
});

test('stopping a running run posts to its stop route with a JSON body', async () => {
  await open('#/live');
  await page.locator('h1', { hasText: 'Keep the scores when the page reloads' }).waitFor(WAIT);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.locator('[data-confirm]').click();
  await toast('#214 stopped');
  assert.deepEqual(writes(), [{ method: 'POST', path: '/api/runs/score-pad/214/stop', body: {}, contentType: JSON_TYPE }]);
});

test('an answer to a stopped item is posted with its retry, and the item leaves the inbox', async () => {
  await open('#/inbox');
  await card('#401 stopped').locator('[data-answer]').click();
  await page.locator('#ans-401').fill('Three, with a column each.');
  await page.locator('[data-post]').click();
  await toast('Answer posted on #401 · retry queued');
  await card('#401 stopped').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(writes(), [
    { method: 'POST', path: '/api/items/score-pad/401/retry', body: { answer: 'Three, with a column each.' }, contentType: JSON_TYPE },
  ]);
});

test('a plain retry of a stopped item sends an empty JSON body, and the item leaves the inbox', async () => {
  await open('#/inbox');
  await card('#398 stopped').locator('[data-retry]').click();
  await toast('#398 retry queued');
  await card('#398 stopped').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(writes(), [{ method: 'POST', path: '/api/items/score-pad/398/retry', body: {}, contentType: JSON_TYPE }]);
});

test('approving a ready issue for implement posts the stage, and the issue leaves the inbox', async () => {
  await open('#/inbox');
  await card('#430 ready').locator('[data-implement]').click();
  await toast('#430 labelled agent:implement');
  await card('#430 ready').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(writes(), [{ method: 'POST', path: '/api/issues/score-pad/430/approve', body: { stage: 'implement' }, contentType: JSON_TYPE }]);
});

test('approving setup once its diff is read posts the commit, and the item leaves the inbox', async () => {
  await open('#/inbox');
  const setup = card('#407 setup approval');
  await setup.locator('.df-b').first().waitFor(WAIT);
  assert.ok(reads().includes('/api/items/score-pad/407/setup-diff'));
  assert.equal(await setup.locator('[data-approve]').isDisabled(), true);
  // The owner reads each file's diff to its end: the first is open, the second opens on a click.
  const readToEnd = (file: string) => setup.locator(`[aria-label="${file} diff"]`).evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await readToEnd('package.json');
  await setup.locator('.df-h', { hasText: 'package-lock.json' }).click();
  await readToEnd('package-lock.json');
  await setup.locator('[data-approve]:not([disabled])').click(WAIT);
  await toast(`Setup approved for ${SETUP_SHA.slice(0, 7)} · runs on the next poll`);
  await setup.waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(writes(), [
    { method: 'POST', path: '/api/items/score-pad/407/approve-setup', body: { sha: SETUP_SHA }, contentType: JSON_TYPE },
  ]);
});

test('a changed setting is sent as a JSON patch, and its reset deletes the change', async () => {
  await open('#/settings');
  const field = page.locator('#set-sessionIdleMin');
  await field.waitFor(WAIT);
  await field.fill('40');
  await field.blur();
  const reset = page.getByRole('button', { name: 'reset' });
  await reset.waitFor(WAIT);
  assert.equal(await page.locator('.srow .chip', { hasText: 'page' }).count(), 1);

  await reset.click();
  await reset.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await field.inputValue(), '25');
  assert.deepEqual(writes(), [
    { method: 'PATCH', path: '/api/settings', body: { sessionIdleMin: 40 }, contentType: JSON_TYPE },
    { method: 'DELETE', path: '/api/settings/sessionIdleMin', body: null, contentType: JSON_TYPE },
  ]);
});

test('a History run opens from the list, and the page switches between its runs', async () => {
  await open('#/history');
  await page.locator('tbody tr', { hasText: 'Sort players by score' }).first().locator('a').click();
  await page.locator('.crumb', { hasText: '#207 review' }).waitFor(WAIT);
  assert.match(page.url(), /#\/history\/207\?run=2$/);
  assert.equal((await page.locator('h1').textContent())?.trim(), 'Sort players by score');
  assert.ok(reads().includes('/api/history/score-pad/207'));

  await page.locator('[data-runs] a', { hasText: 'run 1' }).click();
  await page.locator('.crumb', { hasText: '#207 implement' }).waitFor(WAIT);
  assert.equal(await page.locator('[data-runs] a[aria-current="page"]').textContent().then((t) => t?.trim()), 'run 1');
  assert.match(await page.locator('[data-outcome]').textContent() ?? '', /stopped/);
  assert.deepEqual(writes(), []);
});

/** The running pipeline node's ring and its pulsing dot on Live, in the normal or the compact size. */
const runningNode = (compact: boolean) => page.locator(`.nd.st-running${compact ? '.compact' : ':not(.compact)'}`).first();

for (const [width, compact] of [[1440, false], [2560, true], [3840, true]] as const) {
  test(`the running ${compact ? 'compact' : 'normal'} node's dot fills its ring's inner box at ${width}px`, async () => {
    await page.setViewportSize({ width, height: 900 });
    await open('#/live');
    const node = runningNode(compact);
    await node.locator('.live').waitFor(WAIT);
    const { ring, dot } = await node.evaluate((nd) => {
      const shape = nd.querySelector('.shape') as HTMLElement;
      const r = shape.getBoundingClientRect();
      const s = getComputedStyle(shape);
      const [top, right, bottom, left] = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(parseFloat);
      const d = (nd.querySelector('.live') as Element).getBoundingClientRect();
      return {
        ring: { x: r.x + left, y: r.y + top, width: r.width - left - right, height: r.height - top - bottom },
        dot: { x: d.x, y: d.y, width: d.width, height: d.height },
      };
    });
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      assert.ok(Math.abs(dot[key] - ring[key]) < 0.01, `dot ${key} ${dot[key]} should be the ring's inner ${key} ${ring[key]}`);
    }
  });
}

test('the running node\'s dot is drawn in the centre of its ring at 1440px', async () => {
  await open('#/live');
  const node = runningNode(false);
  await node.locator('.live').waitFor(WAIT);
  const box = await node.locator('.shape').boundingBox();
  assert.ok(box);
  const clip = { x: Math.floor(box.x) - 2, y: Math.floor(box.y) - 2, width: Math.ceil(box.width) + 4, height: Math.ceil(box.height) + 4 };
  const shot = async () => (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
  const style = (css: string) => node.evaluate((nd, text) => {
    let tag = document.getElementById('e2e-centre');
    if (!tag) { tag = document.createElement('style'); tag.id = 'e2e-centre'; document.head.append(tag); }
    tag.textContent = text;
  }, css);
  // The dot's pixels are what hiding it changes; the ring's are what clearing the border colour changes.
  await style('.nd.st-running .shape{box-shadow:none!important}');
  const full = await shot();
  await style('.nd.st-running .shape{box-shadow:none!important}.nd.st-running .live{visibility:hidden}');
  const noDot = await shot();
  await style('.nd.st-running .shape{box-shadow:none!important;border-color:transparent!important}.nd.st-running .live{visibility:hidden}');
  const noRing = await shot();
  const centres = await page.evaluate(async (pngs) => {
    const pixels = async (png: string) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, img.width, img.height);
    };
    const [a, b, c] = await Promise.all(pngs.map(pixels));
    const centre = (p: ImageData, q: ImageData) => {
      let sum = 0, sx = 0, sy = 0;
      for (let i = 0; i < p.data.length; i += 4) {
        const w = Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]);
        const px = (i / 4) % p.width, py = Math.floor(i / 4 / p.width);
        sum += w; sx += w * (px + 0.5); sy += w * (py + 0.5);
      }
      return { x: sx / sum, y: sy / sum, sum };
    };
    return { dot: centre(a, b), ring: centre(b, c) };
  }, [full, noDot, noRing]);
  assert.ok(centres.dot.sum > 0 && centres.ring.sum > 0, 'the dot and the ring should both show');
  const off = Math.hypot(centres.dot.x - centres.ring.x, centres.dot.y - centres.ring.y);
  assert.ok(off < 1, `the dot's centre should be under 1px from the ring's; it is ${off.toFixed(2)}px off (${JSON.stringify(centres)})`);
});
