// Decides which request may use the cockpit page (ADR 0011). Pure: no I/O.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

/**
 * The name of the cookie that holds the token: `cockpit-<port>`. Browsers share cookies across the ports of one host,
 * so each listener needs its own name, or two factories log each other out.
 * @param {string} self the listener's own address, as `gate` gets it
 * @returns {string}
 */
export function cookieName(self) {
  const url = new URL(self);
  return `cockpit-${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
}

/** The methods that change something: they need the page's own `Origin`, and only they have a body read. */
export const WRITES = ['POST', 'PATCH', 'DELETE'];

/**
 * A fresh secret for the cockpit link and cookie.
 * @returns {string} 64 hex characters
 */
export function newToken() {
  return randomBytes(32).toString('hex');
}

/**
 * Whether a request may use the cockpit page, and what to answer when it may not.
 * The token is checked first; writes (POST, PATCH, DELETE) then also need the page's own origin.
 * @param {{ method: string, url: string, cookie?: string, origin?: string }} req the raw request line and headers
 * @param {{ token: string, self: string, secure?: boolean, maxAgeSec?: number | null }} keys `self` is the listener's own address,
 *   `http://127.0.0.1:<port>` or `https://<host>:<port>`; `secure` adds `Secure` to the cookie (HTTPS only);
 *   `maxAgeSec` makes the cookie outlive the browser's session (webToken 'file'), null leaves it a session cookie
 * @returns {{ status: 200 } | { status: 302, location: string, setCookie: string } | { status: 401 | 403, error: string }}
 *   302 when the link's `?t=` holds the token: set the cookie and go to the same address without `t`
 */
export function gate(req, { token, self, secure = false, maxAgeSec = null }) {
  const url = URL.parse(req.url, self);
  if (url === null) return { status: 401, error: 'bad address: open the link the terminal printed' };
  const t = url.searchParams.get('t');
  if (t !== null) {
    if (!same(t, token)) return { status: 401, error: 'wrong link: open the link the terminal printed' };
    url.searchParams.delete('t');
    return {
      status: 302,
      location: url.pathname + url.search,
      setCookie: `${cookieName(self)}=${token}; HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}${maxAgeSec === null ? '' : `; Max-Age=${maxAgeSec}`}`,
    };
  }
  if (!same(cookieValue(req.cookie, cookieName(self)), token)) {
    return { status: 401, error: 'not logged in: open the link the terminal printed' };
  }
  if (WRITES.includes(req.method.toUpperCase()) && req.origin !== self) {
    return { status: 403, error: 'changes are only taken from the cockpit page itself' };
  }
  return { status: 200 };
}

/**
 * Whether an address is loopback, private or link-local: 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16,
 * ::1 and fe80::/10, also IPv4 written as `::ffff:a.b.c.d`. Anything else, junk too, is false.
 * @param {string} ip
 * @returns {boolean}
 */
export function isPrivateAddress(ip) {
  const mapped = /^::ffff:(.+)$/i.exec(ip);
  const v4 = mapped ? mapped[1] : ip;
  if (isIPv4(v4)) {
    const [a, b] = v4.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (mapped || !isIPv6(ip)) return false;
  if (ip === '::1') return true;
  const first = Number.parseInt(ip.split(':')[0], 16);
  return first >= 0xfe80 && first <= 0xfebf;
}

/**
 * The address the cockpit listens on in the home network.
 * @param {Record<string, { address: string, family: string | number, internal: boolean }[] | undefined>} interfaces
 *   as `os.networkInterfaces()` gives them
 * @param {string} webHost `'lan'` or an IPv4 address
 * @returns {string | null} for `'lan'` the one private IPv4 address that is not internal, for an address that address
 *   when an interface has it; null when there is none, or `'lan'` finds several
 */
export function lanAddress(interfaces, webHost) {
  const all = Object.values(interfaces).flatMap((list) => list ?? []);
  if (webHost !== 'lan') return all.some((i) => i.address === webHost) ? webHost : null;
  const found = all.filter((i) => !i.internal && (i.family === 'IPv4' || i.family === 4) && isPrivateAddress(i.address));
  return found.length === 1 ? found[0].address : null;
}

/** The value of the cookie called `name` in a raw `Cookie` header, or null. */
function cookieValue(header = '', name = '') {
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at >= 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** Compares in constant time; a different length is no match. */
function same(given, token) {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
