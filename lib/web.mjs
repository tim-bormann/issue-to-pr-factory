// The cockpit's web server (ADR 0011): built page files, the live state as a stream,
// and a bare page while the full one is not built. Thin adapter around node:http and node:https.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { extname, join, resolve, sep } from 'node:path';
import { WRITES, gate, isPrivateAddress } from './web-auth.mjs';
import { match, readJson } from './web-routes.mjs';

/** @typedef {import('./cockpit-types.mjs').CockpitState} CockpitState */
/** @typedef {import('./cockpit-types.mjs').CockpitRoute} CockpitRoute */
/** @typedef {import('node:http').ServerResponse} Response */

const HOST = '127.0.0.1';
const WAIT_MS = 250;
const MAX_BODY = 64 * 1024;
const FAILED = 'the cockpit hit an error; see the terminal';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// Vite names the files under assets/ by their content, so the browser may keep them for good;
// every other page file is checked again on each load, so a new build shows at once.
const FOREVER = 'public, max-age=31536000, immutable';
const RECHECK = 'no-cache';

/**
 * @typedef {{ host: string, cert: string, key: string, allow?: (ip: string) => boolean }} Lan
 *   the home network listener: its address, PEM certificate and key, and which senders may connect
 *   (default: private addresses only)
 */

/**
 * Start the cockpit server on 127.0.0.1, and with `lan` also over HTTPS on `lan.host` and the same port.
 * Every request goes through `gate` first, with the address of the listener it came in on. A request that then
 * matches one of `routes` goes to it: a write's body must be `application/json`, at most 64 KB, else 400.
 * A GET route's 200 answer carries an `ETag` (a hash of its body) and `cache-control: no-cache`; a request whose
 * `If-None-Match` holds that ETag gets 304 and no body.
 * @param {{ port: number, state: () => CockpitState, dist: string, token: string | (() => string), lan?: Lan,
 *   routes?: Record<string, CockpitRoute>, log?: (line: string) => void, maxAgeSec?: number | null }} opts
 *   `port` 0 = any free port; `token` the token, or what gives it per request (a token file, lib/cockpit-token.mjs);
 *   `maxAgeSec` the cookie's lifetime, null for a session cookie; `dist` is the folder of built page files; `routes` keyed like
 *   `'POST /api/runs/:issue/stop'` (see lib/web-routes.mjs); `log` gets the error of a route that throws (then 500)
 * @returns {Promise<{ url: string, link: string, lanUrl: string | null, lanLink: string | null, lanError: string | null,
 *   changed: () => void, close: () => Promise<void> }>}
 *   `link` and `lanLink` hold the token: print them, never log them. `lanUrl` and `lanLink` are null without `lan`
 *   or when its listener could not start; `lanError` then says why, and the page runs on 127.0.0.1 only.
 *   `changed()` sends the state to open streams, at most once per 250 ms and always the last one.
 *   `close()` first sends a change still inside the wait, then ends the streams and frees the port on both listeners.
 *   Rejects with `cockpit could not start: port <n> is in use`, and `code` `EADDRINUSE`, when the port is taken on 127.0.0.1.
 */
export function startWeb({ port, state, dist, token: tokenOf, lan, routes = {}, log = () => {}, maxAgeSec = null }) {
  // A token file is read again per request (lib/cockpit-token.mjs), so a rotation logs browsers out without a restart.
  const current = typeof tokenOf === 'function' ? tokenOf : () => tokenOf;
  const root = resolve(dist);
  /** @type {Set<Response>} */
  const clients = new Set();
  let self = '';
  /** @type {NodeJS.Timeout | null} */
  let timer = null;

  const send = (/** @type {Response} */ res) => {
    if (res.destroyed || res.writableEnded) return;
    res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
  };

  /** The request handler of one listener; `here` gives its own address once it listens. */
  const handler = (/** @type {() => string} */ here, /** @type {boolean} */ secure) =>
    (/** @type {import('node:http').IncomingMessage} */ req, /** @type {Response} */ res) => {
      res.on('error', () => {});
      handle(req, res, here(), secure).catch(() => {
        if (!res.headersSent) json(res, 404, { error: 'not found' });
        else res.destroy();
      });
    };
  const server = createServer(handler(() => self, false));
  /** @type {import('node:https').Server | null} */
  let lanServer = null;

  /**
   * @param {import('node:http').IncomingMessage} req @param {Response} res
   * @param {string} self the listener's own address @param {boolean} secure
   */
  async function handle(req, res, self, secure) {
    const verdict = gate(
      { method: req.method ?? 'GET', url: req.url ?? '/', cookie: req.headers.cookie, origin: req.headers.origin },
      { token: current(), self, secure, maxAgeSec },
    );
    if (verdict.status === 302) {
      res.writeHead(302, { location: verdict.location, 'set-cookie': verdict.setCookie });
      res.end();
      return;
    }
    if (verdict.status !== 200) {
      json(res, verdict.status, { error: verdict.error });
      return;
    }
    const url = URL.parse(req.url ?? '/', self);
    const path = url?.pathname ?? '';
    const route = match(req.method ?? 'GET', path, routes);
    if (route !== null) return answer(req, res, route, url?.searchParams ?? new URLSearchParams());
    if (req.method !== 'GET') return json(res, 404, { error: 'not found' });
    if (path === '/api/events') return stream(req, res);
    if (path.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    const file = inside(root, path === '/' ? '/index.html' : path);
    if (file !== null && (await isFile(file))) {
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': file.startsWith(join(root, 'assets') + sep) ? FOREVER : RECHECK,
      });
      res.end(await readFile(file));
      return;
    }
    if (path === '/') {
      res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': RECHECK });
      res.end(BARE);
      return;
    }
    json(res, 404, { error: 'not found' });
  }

  /**
   * Reads a write's body, calls the route and sends its answer as JSON.
   * @param {import('node:http').IncomingMessage} req @param {Response} res
   * @param {{ handler: CockpitRoute, params: Record<string, any> }} route @param {URLSearchParams} query
   */
  async function answer(req, res, { handler, params }, query) {
    let body = {};
    if (WRITES.includes((req.method ?? '').toUpperCase())) {
      const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') return refuse(res, 'send the body as application/json');
      const text = await readBody(req);
      if (text === null) return refuse(res, 'the request body is over 64 KB');
      const parsed = readJson(text);
      if ('error' in parsed) return refuse(res, parsed.error);
      body = parsed.value;
    }
    try {
      const reply = await handler({ params, body, query });
      if (typeof reply !== 'object' || reply === null || !Number.isInteger(reply.status)) {
        throw new Error(`the route answered ${JSON.stringify(reply) ?? String(reply)}, not { status, body }`);
      }
      if (req.method === 'GET' && reply.status === 200) kept(req, res, reply.body);
      else json(res, reply.status, reply.body);
    } catch (e) {
      log(`cockpit: ${req.method} ${URL.parse(req.url ?? '/', 'http://x')?.pathname} failed: ${e?.message ?? e}`);
      if (!res.headersSent) json(res, 500, { error: FAILED });
      else res.destroy();
    }
  }

  /** @param {import('node:http').IncomingMessage} req @param {Response} res */
  function stream(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    clients.add(res);
    res.on('close', () => clients.delete(res));
    req.on('close', () => clients.delete(res));
    send(res);
  }

  const changed = () => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      for (const res of clients) send(res);
    }, WAIT_MS);
  };

  /** @type {Promise<void> | null} */
  let closing = null;
  const close = () => (closing ??= new Promise((done) => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
      for (const res of clients) send(res);
    }
    for (const res of clients) res.end();
    clients.clear();
    const servers = lanServer === null ? [server] : [server, lanServer];
    let left = servers.length;
    for (const s of servers) {
      s.close(() => { if (--left === 0) done(); });
      s.closeAllConnections();
    }
  }));

  return new Promise((ok, fail) => {
    server.once('error', (/** @type {NodeJS.ErrnoException} */ e) => {
      fail(e.code === 'EADDRINUSE' ? Object.assign(new Error(`cockpit could not start: port ${port} is in use`), { code: e.code }) : e);
    });
    server.listen(port, HOST, async () => {
      const address = server.address();
      const actual = typeof address === 'object' && address !== null ? address.port : port;
      self = `http://${HOST}:${actual}`;
      const home = lan ? await listenLan(lan, actual) : { url: null, error: null };
      ok({
        url: self, link: `${self}/?t=${current()}`,
        lanUrl: home.url, lanLink: home.url === null ? null : `${home.url}/?t=${current()}`, lanError: home.error,
        changed, close,
      });
    });
  });

  /**
   * Listens over HTTPS on the home network. A sender `allow` refuses is cut off before anything is read.
   * @param {Lan} lan @param {number} at the port
   * @returns {Promise<{ url: string, error: null } | { url: null, error: string }>}
   */
  function listenLan({ host, cert, key, allow = isPrivateAddress }, at) {
    const url = `https://${host}:${at}`;
    return new Promise((done) => {
      let secureServer;
      try {
        secureServer = createSecureServer({ cert, key }, handler(() => url, true));
      } catch (e) {
        done({ url: null, error: e.message });
        return;
      }
      secureServer.on('connection', (socket) => {
        if (!allow(socket.remoteAddress ?? '')) socket.destroy();
      });
      secureServer.once('error', (/** @type {NodeJS.ErrnoException} */ e) => {
        done({ url: null, error: e.code === 'EADDRINUSE' ? `port ${at} is in use on ${host}` : e.message });
      });
      secureServer.listen(at, host, () => {
        lanServer = secureServer;
        done({ url, error: null });
      });
    });
  }
}

/** The file a URL path names inside `root`, or null when it would leave `root` or is not valid. */
function inside(root, path) {
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const file = resolve(join(root, `.${decoded}`));
  return file.startsWith(root + sep) ? file : null;
}

/**
 * A request body as text, or null once it is over 64 KB; then the rest is left unread.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<string | null>}
 */
function readBody(req) {
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return Promise.resolve(null);
  return new Promise((done, fail) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on('data', (/** @type {Buffer} */ c) => {
      size += c.length;
      if (size > MAX_BODY) {
        req.pause();
        req.removeAllListeners('data');
        done(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

/** A 400 for a bad body; the connection closes, so a body left unread is never read. */
function refuse(res, error) {
  res.writeHead(400, { 'content-type': 'application/json', connection: 'close' });
  res.end(JSON.stringify({ error }));
}

async function isFile(file) {
  return (await stat(file).catch(() => null))?.isFile() ?? false;
}

/** @param {Response} res @param {number} status @param {unknown} body */
function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * A GET's 200 JSON answer with an ETag; 304 and no body when the request already holds that ETag.
 * @param {import('node:http').IncomingMessage} req @param {Response} res @param {unknown} body
 */
function kept(req, res, body) {
  const text = JSON.stringify(body) ?? '';
  const etag = `"${createHash('sha1').update(text).digest('hex')}"`;
  const held = (req.headers['if-none-match'] ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (held.includes(etag) || held.includes('*')) {
    res.writeHead(304, { etag, 'cache-control': RECHECK });
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json', etag, 'cache-control': RECHECK });
  res.end(text);
}

// Shown at / until `npm run build` in web/ has made dist/index.html.
const BARE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>cockpit</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:2em}li{font-family:monospace}.w{color:#a60}</style>
</head>
<body>
<h1 id="repo">cockpit</h1>
<p>phase: <b id="phase">…</b></p>
<ul id="warnings" class="w"></ul>
<ul id="runs"></ul>
<p><small>the full page is not built: run <code>npm run build</code> in <code>web/</code></small></p>
<script>
const $ = (id) => document.getElementById(id);
const items = (ul, lines) => ul.replaceChildren(...lines.map((t) => {
  const li = document.createElement('li');
  li.textContent = t;
  return li;
}));
new EventSource('/api/events').addEventListener('state', (e) => {
  const s = JSON.parse(e.data);
  $('repo').textContent = s.repo;
  $('phase').textContent = s.phase;
  items($('warnings'), s.warnings);
  items($('runs'), s.runs.map((r) => '#' + r.issue + ' ' + r.stage + ' ' + r.status
    + ' · ' + (r.step ?? '-') + ' · $' + r.costUsd.toFixed(2) + ' · ' + r.denials + ' denied'));
});
</script>
</body>
</html>
`;
