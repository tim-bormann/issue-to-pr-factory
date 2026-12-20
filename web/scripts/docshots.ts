// `npm run docshots`: the pictures of the cockpit page in docs/img/, used by README.md and docs/cockpit.md. Each screen
// is shot in the dark theme against the fake API that serves several targets (scripts/fake-api.ts), so the pictures
// show the repo tags and the picker. They are 1440 × 900 at device scale 2 (2880 × 1800 pixels), except Live and
// Settings. Live is shot at 2000 × 1250 at scale 1.44, the same 2880 × 1800 pixels: narrower, Live shows one run and no
// "Waits for you". Settings is shot full page, 1440 wide at scale 2, as tall as the page.
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

// Node runs this file as it is, and tsc refuses a '.ts' import path here: the module is loaded by its URL, typed by name.
const { startFakeApi } = (await import(new URL('./fake-api.ts', import.meta.url).href)) as typeof import('./fake-api');
const { liveReady, openReady } = (await import(new URL('./ready.ts', import.meta.url).href)) as typeof import('./ready');

const WEB = resolve(import.meta.dirname, '..');
const DIST = join(WEB, 'dist');
const OUT = resolve(WEB, '../docs/img');

// Each picture: its file, the page's address, what shows once the screen has its data, and the viewport if not 1440 × 900.
type Shot = { file: string; path: string; ready: string[]; width?: number; height?: number; scale?: number; fullPage?: true };
const SHOTS: Shot[] = [
  { file: 'cockpit-live.png', path: '/', ready: [...liveReady(2000), '.repo', '[data-halted]'], width: 2000, height: 1250, scale: 1.44 },
  { file: 'cockpit-inbox.png', path: '/#/inbox', ready: ['main .repo', '.ic .df-b'] },
  // The list once loaded: its rows carry the repo tags, the skeleton does not.
  { file: 'cockpit-history.png', path: '/#/history', ready: ['main tbody .repo'] },
  // #207: an issue that ran twice, its rework, checks and fix, and a refused tool call.
  { file: 'cockpit-history-run.png', path: '/#/history/score-pad/207', ready: ['[data-outcome]'] },
  { file: 'cockpit-stats.png', path: '/#/stats', ready: ['.tile'] },
  { file: 'cockpit-settings.png', path: '/#/settings', ready: ['.acc .link', '[aria-label="Trust settings"] .lock'], fullPage: true },
  { file: 'cockpit-repos.png', path: '/#/repos', ready: ['[data-target]', '[data-halted]'] },
];

const fake = await startFakeApi({ dist: DIST, repos: true });
// Chromium cannot nest its own sandbox inside the factory's agent sandbox.
const browser = await chromium.launch({ args: process.env.PW_CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
try {
  for (const shot of SHOTS) {
    const context = await browser.newContext({
      viewport: { width: shot.width ?? 1440, height: shot.height ?? 900 }, deviceScaleFactor: shot.scale ?? 2, colorScheme: 'dark',
    });
    const page = await context.newPage();
    await openReady(page, fake.base + shot.path, shot.ready);
    await page.evaluate(() => document.fonts.ready);
    // The page scrolls inside main, not the document: to shoot it whole, the viewport grows by what main hides.
    if (shot.fullPage) {
      const hidden = await page.evaluate(() => { const main = document.querySelector('main'); return main ? main.scrollHeight - main.clientHeight : 0; });
      const viewport = page.viewportSize();
      if (viewport && hidden > 0) await page.setViewportSize({ width: viewport.width, height: viewport.height + hidden });
    }
    await page.screenshot({ path: join(OUT, shot.file) });
    await context.close();
  }
  console.log(`${SHOTS.length} pictures in docs/img/`);
} finally {
  await browser.close();
  await fake.close();
}
