// What `npm run shots` and `npm run docshots` share: how to open a screen of the page and wait until it has its data.
import type { Page } from 'playwright';

/**
 * What shows once Live has its data at this width: the inbox's cards under "Waits for you" (on a desk, where Live has
 * no inbox, the nav's badge), and at 3200 px and up the last 30 days too.
 * @param width the viewport's width in CSS pixels
 * @returns the selectors to wait for, in order
 */
export const liveReady = (width: number) => [
  width < 640 || width >= 2000 ? '[aria-label="Waits for you"] .ic' : '.badge',
  ...(width >= 3200 ? ['[aria-label="Last 30 days"] .tile'] : []),
];

/**
 * Opens `url` and waits for each of `ready`. Throws when the page stays empty (a build or connect
 * error) or a selector does not show within 10 seconds, instead of letting a blank page be saved.
 * @param page the browser tab
 * @param url the page's address
 * @param ready the selectors to wait for, in order
 * @returns once the screen is ready to shoot
 */
export async function openReady(page: Page, url: string, ready: string[]): Promise<void> {
  await page.goto(url, { waitUntil: 'load' }); // never 'networkidle': the live stream stays open
  await page.waitForFunction(() => (document.querySelector('#app')?.children.length ?? 0) > 0, null, { timeout: 10_000 });
  for (const selector of ready) await page.waitForSelector(selector, { timeout: 10_000 });
}
