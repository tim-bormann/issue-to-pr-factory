// Finds the cockpit API route a request names, and reads its JSON body (ADR 0011). Pure: no I/O.

/** @typedef {import('./cockpit-types.mjs').CockpitRoute} CockpitRoute */

/**
 * The route for a request.
 * @param {string} method
 * @param {string} path the URL path, without the query
 * @param {Record<string, CockpitRoute>} routes keys like `'POST /api/runs/:issue/stop'`; a `:name` part matches
 *   one path segment of digits only, except `:key`, which matches one segment of letters only, and `:target`, which
 *   matches a target's name: letters, digits, `.`, `_` and `-`, a letter or digit first
 * @returns {{ handler: CockpitRoute, params: Record<string, any> } | null} null when no route matches;
 *   `params` holds each `:name` part as a number, and `:key` and `:target` as text
 */
export function match(method, path, routes) {
  const parts = path.split('/');
  for (const [key, handler] of Object.entries(routes)) {
    const [want, pattern] = key.split(' ');
    if (want !== method.toUpperCase()) continue;
    const wanted = pattern.split('/');
    if (wanted.length !== parts.length) continue;
    /** @type {Record<string, any>} */
    const params = {};
    const fits = wanted.every((w, i) => {
      if (!w.startsWith(':')) return w === parts[i];
      if (w === ':key') {
        if (!/^[A-Za-z]+$/.test(parts[i])) return false;
        params.key = parts[i];
        return true;
      }
      if (w === ':target') {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(parts[i])) return false;
        params.target = parts[i];
        return true;
      }
      if (!/^\d+$/.test(parts[i])) return false;
      params[w.slice(1)] = Number(parts[i]);
      return true;
    });
    if (fits) return { handler, params };
  }
  return null;
}

/**
 * A request body as JSON.
 * @param {string} text
 * @returns {{ ok: true, value: unknown } | { ok: false, error: string }} an empty body is `{}`
 */
export function readJson(text) {
  if (text.trim() === '') return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, error: 'the request body is not JSON' };
  }
}
