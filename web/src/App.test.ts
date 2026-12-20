import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, type Router } from 'vue-router';
import App from './App.vue';
import { useToasts } from './composables/useToasts';
import { createAppRouter } from './router';
import { useCockpitStore } from './stores/cockpit';
import { useInboxStore } from './stores/inbox';

class FakeEventSource {
  static last: FakeEventSource;
  url: string;
  closed = false;
  onerror: (() => void) | null = null;
  listeners: Record<string, ((e: MessageEvent) => void)[]> = {};
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  close() {
    this.closed = true;
  }
}

let pinia: Pinia;
let router: Router;

function mountApp() {
  return mount(App, { global: { plugins: [pinia, router] } });
}

// A matchMedia for a window this many pixels wide.
function width(px: number) {
  vi.stubGlobal('matchMedia', (media: string) => {
    const max = /max-width:\s*([\d.]+)px/.exec(media);
    const min = /min-width:\s*([\d.]+)px/.exec(media);
    return {
      media,
      matches: (!max || px <= Number(max[1])) && (!min || px >= Number(min[1])),
      addEventListener() {},
      removeEventListener() {},
    };
  });
}

function receive(over: object = {}) {
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [], ...over });
}

/** `/api/access` answers this, or with this status; without an answer it never answers. Other reads answer 200. */
function accessAnswers(answer?: { home: string | null } | number) {
  vi.stubGlobal('fetch', (url: string) => {
    if (url !== '/api/access') return Promise.resolve({ status: 200 });
    if (answer === undefined) return new Promise(() => {});
    if (typeof answer === 'number') return Promise.resolve(new Response('{"error":"no"}', { status: answer }));
    const home = answer.home;
    return Promise.resolve(new Response(JSON.stringify({
      local: 'http://127.0.0.1:7777', home, homeLink: home && `${home}/?token=t`, fingerprint: '',
    })));
  });
}

const running = {
  issue: 13, stage: 'implement', title: 'Add a sort order', status: 'running', startedAt: 0, session: null, step: null,
  lastStepAt: null, endedAt: null, end: null, costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, denials: 0, sessions: 0,
  steps: [], activity: [],
} as const;

beforeEach(async () => {
  pinia = createPinia();
  setActivePinia(pinia);
  router = createAppRouter(createMemoryHistory());
  await router.push('/');
  width(1440);
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', () => Promise.resolve({ status: 200 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

test('on a desk, the frame has the status bar, the rail and the route in main', async () => {
  const app = mountApp();
  receive();
  await app.vm.$nextTick();
  expect(app.find('.sb').exists()).toBe(true);
  expect(app.find('.body .rail').exists()).toBe(true);
  expect(app.find('.body main').text()).toContain('Nothing to do.');
  expect(app.find('.tabs').exists()).toBe(false);
});

test('the theme switch in the status bar switches between light and dark', async () => {
  const app = mountApp();
  await app.find('[aria-label="Light theme"]').trigger('click');
  expect(document.documentElement.dataset.theme).toBe('light');
  await app.find('[aria-label="Dark theme"]').trigger('click');
  expect(document.documentElement.dataset.theme).toBe('dark');
});

test('on a phone, the frame has the top line, the scroll area and the tabs', async () => {
  width(390);
  const app = mountApp();
  receive();
  await app.vm.$nextTick();
  expect(app.find('.app').classes()).toContain('phone');
  expect(app.find('.top').text()).toContain('acme/score-pad');
  expect(app.find('.scroll').text()).toContain('All fine');
  expect(app.find('.tabs a').text()).toBe('Live');
  expect(app.find('.sb').exists()).toBe(false);
  expect(app.find('.rail').exists()).toBe(false);
});

test('on a phone, a stopped factory shows the halted pill', async () => {
  width(390);
  const app = mountApp();
  receive({ phase: 'stopped' });
  await app.vm.$nextTick();
  expect(app.find('.top .p-fail').text()).toBe('halted');
});

test('on a phone, offline shows the offline pill and the banner', async () => {
  width(390);
  const app = mountApp();
  receive();
  useCockpitStore().lost();
  await app.vm.$nextTick();
  expect(app.find('.top .p-idle').text()).toBe('offline');
  expect(app.find('.banner').exists()).toBe(true);
});

test('offline on a desk, the banner shows under the status bar', async () => {
  const app = mountApp();
  useCockpitStore().lost();
  await app.vm.$nextTick();
  expect(app.find('.banner').text()).toContain('Factory offline — reconnecting…');
});

test('wide, Live shows every running run as a card and the rail lists Running', async () => {
  width(2560);
  const app = mountApp();
  receive({ runs: [running, { ...running, issue: 19, title: 'Add a filter', startedAt: 1 }] });
  await app.vm.$nextTick();
  expect(app.find('.rail').exists()).toBe(true);
  expect(app.findAll('[data-section=running] .rrow .tag').map((t) => t.text())).toEqual(['#13', '#19']);
  expect(app.findAll('main .runs article')).toHaveLength(2);
});

test('on a phone, Live shows the factory state and the runs as cards', async () => {
  width(390);
  const app = mountApp();
  receive({ runs: [running] });
  await app.vm.$nextTick();
  expect(app.find('.scroll [aria-label="Factory state"]').exists()).toBe(true);
  expect(app.find('.scroll a.pcard').text()).toContain('Add a sort order');
  expect(app.find('.scroll [aria-label="Run pipeline"]').exists()).toBe(false);
});

test('on a phone, a run page shows the run as a list of steps', async () => {
  width(390);
  await router.push('/run/13');
  const app = mountApp();
  receive({ runs: [running] });
  await app.vm.$nextTick();
  expect(app.find('.scroll h1').text()).toBe('Add a sort order');
  expect(app.find('.scroll .vl').exists()).toBe(true);
});

test('on a desk, a run page shows that run on the Live desk', async () => {
  await router.push('/run/19');
  const app = mountApp();
  receive({ runs: [running, { ...running, issue: 19, title: 'Add a filter', startedAt: 1 }] });
  await app.vm.$nextTick();
  expect(app.find('main h1').text()).toBe('Add a filter');
  expect(app.find('main [aria-label="Run pipeline"]').exists()).toBe(true);
});

test('the page shows toasts', async () => {
  const app = mountApp();
  useToasts().toast({ text: 'hello' });
  await app.vm.$nextTick();
  expect(app.find('.toasts').text()).toContain('hello');
});

test('on a desk, the rail lists Running', async () => {
  const app = mountApp();
  receive({ runs: [running] });
  await app.vm.$nextTick();
  expect(app.find('[data-section=running]').text()).toContain('Add a sort order');
});

test('the app applies the stored theme', () => {
  localStorage.setItem('cockpit-theme', 'dark');
  mountApp();
  expect(document.documentElement.dataset.theme).toBe('dark');
});

test('the app follows the stream while mounted', () => {
  const app = mountApp();
  const source = FakeEventSource.last;
  expect(source.url).toBe('/api/events');
  for (const fn of source.listeners.state ?? []) {
    fn(new MessageEvent('state', { data: '{"repo":"acme/score-pad","phase":"running","warnings":[],"poll":null,"runs":[]}' }));
  }
  expect(useCockpitStore().connection).toBe('live');
  expect(useCockpitStore().state?.repo).toBe('acme/score-pad');
  app.unmount();
  expect(source.closed).toBe(true);
});

test('with the store logged out, the page says to open the printed link', async () => {
  const app = mountApp();
  useCockpitStore().loggedOut();
  await app.vm.$nextTick();
  expect(app.text()).toContain('Open the link the factory printed in the terminal.');
  expect(app.find('.sb').exists()).toBe(false);
});

test('once the factory has stopped and the stream is lost, the page says to close this tab and stops retrying', async () => {
  const app = mountApp();
  const source = FakeEventSource.last;
  receive({ phase: 'stopped' });
  source.onerror?.();
  await app.vm.$nextTick();
  expect(useCockpitStore().connection).toBe('ended');
  expect(app.text()).toContain('close this tab');
  expect(app.find('.banner').exists()).toBe(false);
  expect(app.find('.sb').exists()).toBe(false);
  expect(source.closed).toBe(true);
});

test('offline, the frame is dimmed', async () => {
  const app = mountApp();
  expect(app.find('.app').classes()).not.toContain('is-off');
  useCockpitStore().lost();
  await app.vm.$nextTick();
  expect(app.find('.app').classes()).toContain('is-off');
});

test('a new live state loads the inbox', async () => {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(new Response('{"stopped":[],"ready":[{"number":4,"title":"Dark mode","url":"","priority":null,"effort":null,"body":""}],"setup":[]}'));
  });
  const app = mountApp();
  receive();
  await vi.waitFor(() => expect(useInboxStore().count).toBe(1));
  // The Live page also reads the settings when it mounts; only the inbox calls matter here.
  expect(urls.filter((url) => url.startsWith('/api/inbox'))).toEqual(['/api/inbox']);
  app.unmount();
});

test('the Inbox link in the rail and the Inbox tab on a phone show how many wait', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"stopped":[],"ready":[{"number":4,"title":"Dark mode","url":"","priority":null,"effort":null,"body":""}],"setup":[]}')));
  const desk = mountApp();
  receive();
  await vi.waitFor(() => expect(desk.find('.nav .badge').exists()).toBe(true));
  expect(desk.find('.nav .badge').text()).toBe('1');
  desk.unmount();
  width(390);
  const phone = mountApp();
  await vi.waitFor(() => expect(phone.find('.tabs .tb').exists()).toBe(true));
  expect(phone.find('.tabs .tb').text()).toBe('1');
  phone.unmount();
});

const oneReady = '{"stopped":[],"ready":[{"number":4,"title":"Dark mode","url":"","priority":null,"effort":null,"body":""}],"setup":[]}';
const noneWait = '{"stopped":[],"ready":[],"setup":[]}';

test('the tab title is Cockpit before the first live state, then the repo and how many wait', async () => {
  let body = oneReady;
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(body)));
  document.title = 'Cockpit';
  const app = mountApp();
  await app.vm.$nextTick();
  expect(document.title).toBe('Cockpit');
  receive();
  await vi.waitFor(() => expect(document.title).toBe('(1) acme/score-pad · Cockpit'));
  body = noneWait;
  await useInboxStore().load();
  await app.vm.$nextTick();
  expect(document.title).toBe('acme/score-pad · Cockpit');
  app.unmount();
});

test('the inbox is read again after a poll and when a run starts or ends, not on each agent step', async () => {
  const app = mountApp();
  const refresh = vi.spyOn(useInboxStore(), 'refresh');
  const after = async (over: object) => {
    receive(over);
    await app.vm.$nextTick();
    return refresh.mock.calls.length;
  };
  expect(await after({ nextCheckAt: 1000 })).toBe(1);
  expect(await after({ nextCheckAt: 1000, runs: [running] })).toBe(2);
  expect(await after({ nextCheckAt: 1000, runs: [{ ...running, step: 'Read a.ts', lastStepAt: 5 }] })).toBe(2);
  expect(await after({ nextCheckAt: 2000, runs: [running] })).toBe(3);
  expect(await after({ nextCheckAt: 2000, runs: [{ ...running, status: 'parked', endedAt: 9 }] })).toBe(4);
});

test('the icon shows the waiting mark while the inbox has items', async () => {
  let body = oneReady;
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(body)));
  const link = document.createElement('link');
  link.id = 'favicon';
  link.rel = 'icon';
  link.setAttribute('href', 'icons/favicon.svg');
  document.head.append(link);
  const app = mountApp();
  receive();
  await vi.waitFor(() => expect(link.getAttribute('href')).toBe('icons/favicon-wait.svg'));
  body = noneWait;
  await useInboxStore().load();
  await app.vm.$nextTick();
  expect(link.getAttribute('href')).toBe('icons/favicon.svg');
  app.unmount();
  link.remove();
});

test('on a phone, the halted pill explains itself on hover', async () => {
  width(390);
  const app = mountApp();
  receive({ phase: 'stopped' });
  await app.vm.$nextTick();
  expect(app.find('.top .p-fail').attributes('title')).toBe('The factory starts no new runs');
});

test('on a phone, the offline pill and the home link explain themselves on hover', async () => {
  width(390);
  accessAnswers({ home: 'https://192.168.1.20:7778' });
  const app = mountApp();
  receive();
  useCockpitStore().lost();
  await flushPromises();
  expect(app.find('.top .p-idle').attributes('title')).toBe('The cockpit lost the factory and tries again');
  expect(app.find('.top .home').attributes('title')).toBe('Also open on your home network: scan the QR code in Settings');
});

test('on a phone without a home network, the top line says local, not as a link', async () => {
  width(390);
  accessAnswers({ home: null });
  const app = mountApp();
  receive();
  await flushPromises();
  const local = app.find('.top [data-local]');
  expect(local.text()).toBe('local');
  expect(local.element.tagName).not.toBe('A');
  expect(local.attributes('href')).toBeUndefined();
  expect(local.attributes('title'))
    .toBe('The page opens only on this computer. Set webHost to open it on your phone too (README, Cockpit page)');
  expect(app.find('.top .home').exists()).toBe(false);
});

test('on a phone with a home network, the top line links home to Settings', async () => {
  width(390);
  accessAnswers({ home: 'https://192.168.1.20:7778' });
  const app = mountApp();
  receive();
  await flushPromises();
  expect(app.find('.top .home').text()).toBe('home');
  expect(app.find('.top .home').attributes('href')).toBe('/settings');
  expect(app.find('.top [data-local]').exists()).toBe(false);
});

test.each([['before the addresses come', undefined], ['when reading them fails', 500]])(
  'on a phone, %s, the top line shows neither home nor local',
  async (_, answer) => {
    width(390);
    accessAnswers(answer);
    const app = mountApp();
    receive();
    await flushPromises();
    expect(app.find('.top .home').exists()).toBe(false);
    expect(app.find('.top [data-local]').exists()).toBe(false);
  },
);

test('on a phone, the scroll area is the page main', async () => {
  width(390);
  const app = mountApp();
  receive();
  await app.vm.$nextTick();
  expect(app.find('main#main').classes()).toContain('scroll');
  expect(app.find('main').text()).toContain('All fine');
});

test.each([[1440], [390]])('at %ipx, a skip link comes first and moves focus to main without changing the route', async (px) => {
  width(px);
  const app = mount(App, { global: { plugins: [pinia, router] }, attachTo: document.body });
  const skip = app.find('a.skip');
  expect(skip.text()).toBe('Skip to content');
  expect(app.find('.app').element.firstElementChild).toBe(skip.element);
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  skip.element.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(app.find('main').element);
  expect(router.currentRoute.value.fullPath).toBe('/live');
  app.unmount();
});

test('a change of page moves focus to main', async () => {
  const app = mount(App, { global: { plugins: [pinia, router] }, attachTo: document.body });
  expect(document.activeElement).not.toBe(app.find('main').element);
  await router.push('/inbox');
  await app.vm.$nextTick();
  expect(document.activeElement).toBe(app.find('main').element);
  app.unmount();
});

test('the first load and a change of query leave focus where it is', async () => {
  router = createAppRouter(createMemoryHistory());
  const app = mount(App, { global: { plugins: [pinia, router] }, attachTo: document.body });
  await router.push('/live');
  await app.vm.$nextTick();
  expect(document.activeElement).not.toBe(app.find('main').element);
  const button = document.createElement('button');
  document.body.append(button);
  button.focus();
  await router.push('/live?run=13');
  await app.vm.$nextTick();
  expect(document.activeElement).toBe(button);
  button.remove();
  app.unmount();
});
