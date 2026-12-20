// `npm run shots`: screenshots of the built page and of Claude Design's prototype, at the sizes and themes the owner
// checks, for the review to compare (AGENTS.md, Look check). The page gets its fixed live state, settings, stats and
// inbox (with its setup diff) from the fake API (scripts/fake-api.ts); Live, Stats and the inbox are shot, each beside
// the prototype's own screen. History is shot while it loads, against an /api/history that never answers, beside the
// prototype with Data → First load clicked; one run's page is shot too, against a fake whose history answers: the page
// finds the run's target in the history list. The repo parts (the picker, the repo tags, the filter note, a halted
// target) are shot against a fake that serves several targets, one of them halted, beside the prototype with Events →
// A repo halts clicked.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

// Node runs this file as it is, and tsc refuses a '.ts' import path here: the module is loaded by its URL, typed by name.
const { startFakeApi } = (await import(new URL('./fake-api.ts', import.meta.url).href)) as typeof import('./fake-api');
const { liveReady, openReady } = (await import(new URL('./ready.ts', import.meta.url).href)) as typeof import('./ready');

const WEB = resolve(import.meta.dirname, '..');
const DIST = join(WEB, 'dist');
const OUT = join(WEB, 'shots');
const PROTOTYPE = pathToFileURL(resolve(WEB, '../docs/prototype/cockpit.html')).href;
const SIZES = [[390, 844], [1440, 900], [2560, 1440], [3840, 2160]] as const;
const THEMES = ['light', 'dark'] as const;
// Each screen shot of the page and of the prototype, and what shows once the page has its data. Live keeps its old
// file names and waits for the inbox's cards (on a desk, where Live has no inbox, for the nav's badge); at 3200 px and
// up it waits for the last 30 days too, so the look check can compare them (liveReady, scripts/ready.ts). The inbox
// waits for its setup diff.
// A screen whose prototype needs a demo control clicked first names it in `click`: the prototype opens on Settings,
// where the controls are, clicks it, then goes to the screen.
// A screen shot while /api/history never answers says `hang`; one shot against the fake that serves several targets says
// `repos`. `open` names what is clicked on the page once it is ready, `then` what is clicked on the prototype once it is on
// the screen, in order.
type Screen = {
  path: string; hash: string; suffix: string; ready: (width: number) => string[]; click?: string; hang?: true; repos?: true; open?: string;
  then?: string[];
};
// The prototype's screens with a halted repo.
const HALT = '[data-act="demo-halt"]';
// On a desk the status bar names the halted target; a phone has none.
const halted = (width: number) => (width < 640 ? [] : ['[data-halted]']);
const SCREENS: Screen[] = [
  { path: '/', hash: '', suffix: '', ready: liveReady },
  { path: '/#/stats', hash: '#/stats', suffix: '-stats', ready: () => ['.tile'] },
  { path: '/#/inbox', hash: '#/inbox', suffix: '-inbox', ready: () => ['.ic .df-b'] },
  {
    path: '/#/history', hash: '#/history', suffix: '-history-loading', ready: () => ['[aria-busy="true"] .sk'],
    click: '[data-act="fetch"][data-v="loading"]', hang: true,
  },
  // One run's page, with its outcome card's auto-merge line, beside the prototype's run of #409 that auto-merged.
  { path: '/#/history/198', hash: '#/history/409', suffix: '-history-run', ready: () => ['[data-auto-merge]'] },
  // The Repos page: the fake factory serves three targets, one halted, and knows a paused one, as the prototype does.
  { path: '/#/repos', hash: '#/repos', suffix: '-repos', ready: (w) => ['[data-target]', ...halted(w)], repos: true, click: HALT },
  // Live, the inbox and History with every item's repo tag, the picker and the halted target in the status bar.
  { path: '/', hash: '', suffix: '-repos-live', ready: (w) => [...liveReady(w), '.repo', ...halted(w)], repos: true, click: HALT },
  { path: '/#/inbox', hash: '#/inbox', suffix: '-repos-inbox', ready: (w) => ['main .repo', ...halted(w)], repos: true, click: HALT },
  { path: '/#/history', hash: '#/history', suffix: '-repos-history', ready: (w) => ['main .repo', ...halted(w)], repos: true, click: HALT },
  // The picker's list open, with each target's counts.
  {
    path: '/', hash: '', suffix: '-repos-picker', ready: (w) => [...liveReady(w), ...halted(w)], repos: true, click: HALT,
    open: 'button.rpick', then: ['[data-act="rpick"]'],
  },
  // Live narrowed to score-pad: the picker names it, and the page says it shows that repo only.
  {
    path: '/#/live?repo=score-pad', hash: '', suffix: '-repos-filtered', ready: (w) => ['[data-filter-note]', ...halted(w)], repos: true, click: HALT,
    then: ['[data-act="rpick"]', '[data-act="repo"][data-v="score-pad"]'],
  },
];
const hanging = await startFakeApi({ dist: DIST, history: 'hang' });
const answering = await startFakeApi({ dist: DIST });
const several = await startFakeApi({ dist: DIST, repos: true });
// Chromium cannot nest its own sandbox inside the factory's agent sandbox.
const browser = await chromium.launch({ args: process.env.PW_CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
try {
  mkdirSync(OUT, { recursive: true });
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
      const page = await context.newPage();
      for (const screen of SCREENS) {
        const fake = screen.hang ? hanging : screen.repos ? several : answering;
        await openReady(page, fake.base + screen.path, screen.ready(width));
        if (screen.open) await page.locator(screen.open).click();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(OUT, `page${screen.suffix}-${width}-${theme}.png`) });
        if (screen.click) {
          await page.goto(`${PROTOTYPE}#/settings`, { waitUntil: 'load' });
          await page.locator(screen.click).click();
          await page.evaluate((hash) => { location.hash = hash; }, screen.hash || '#/');
          if (!screen.repos) for (const ready of screen.ready(width)) await page.waitForSelector(ready, { timeout: 10_000 });
        } else {
          await page.goto(PROTOTYPE + screen.hash, { waitUntil: 'load' });
        }
        for (const then of screen.then ?? []) await page.locator(then).first().click();
        await page.screenshot({ path: join(OUT, `prototype${screen.suffix}-${width}-${theme}.png`) });
      }
      await context.close();
    }
  }
  console.log(`${SIZES.length * THEMES.length * SCREENS.length * 2} screenshots in web/shots/`);
} finally {
  await browser.close();
  await hanging.close();
  await answering.close();
  await several.close();
}
