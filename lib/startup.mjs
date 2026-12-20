// What the factory checks about its target before the first poll. Pure: no I/O.
/** @import { Config } from './settings.mjs' */

// Configured test and protected paths that are not on the base branch: the target
// file has drifted from the project, and a protection silently does nothing.
/**
 * @param {Partial<Pick<Config, 'target' | 'baseBranch' | 'testDirs' | 'protectedFiles' | 'protectedDirs'>>} cfg
 * @param {(path: string) => boolean} exists
 */
export function driftWarnings(cfg, exists) {
  return configuredPaths(cfg).filter((p) => !exists(p))
    .map((p) => `\`${p}\` is in targets/${cfg.target}.mjs but not on ${cfg.baseBranch} — update the target file`);
}

// The test and protected paths the target file names.
/** @param {Partial<Pick<Config, 'testDirs' | 'protectedFiles' | 'protectedDirs'>>} cfg */
export const configuredPaths = (cfg) => [...(cfg.testDirs ?? []), ...(cfg.protectedFiles ?? []), ...(cfg.protectedDirs ?? [])];

/**
 * The warning for a target whose setup has the host's full network (ADR 0008).
 * @param {Partial<Pick<Config, 'target' | 'setup' | 'setupHosts'>>} cfg
 * @returns {string | null} null when setupHosts is a list or there is no setup
 */
export function setupNetworkWarning(cfg) {
  if (Array.isArray(cfg.setupHosts) || !cfg.setup?.length) return null;
  return `setup runs with the full network: set \`setupHosts\` in targets/${cfg.target}.mjs to the hosts it needs (ADR 0008)`;
}

/**
 * The warning for a target whose setup gets a token for its private sources (ADR 0013).
 * @param {{ privateSources?: { url: string, via: string }[], privateSourceWays?: Record<string, string> }} cfg
 * @returns {string | null} null when no source has via token, as the files say or the page chose
 */
export function setupTokenWarning(cfg) {
  const urls = (cfg.privateSources ?? []).filter((s) => (cfg.privateSourceWays?.[s.url] ?? s.via) === 'token').map((s) => s.url);
  if (!urls.length) return null;
  return `setup gets the token in setupTokenFile for ${urls.join(', ')}: setup's code, which nobody has read, can read it and send it to the hosts it may reach (ADR 0013)`;
}

/**
 * The warning for a cockpit page built before its source last changed: npm start serves the old build.
 * @param {number | null} builtMs when web/dist/index.html last changed; null when it is missing (the page then says to build it)
 * @param {number} sourceMs the newest change among what the page build reads: web/src/ but its tests, web/public/, web/index.html, web/vite.config.ts and web/package.json
 * @returns {string | null} null when there is nothing to warn about
 */
export function staleBuildWarning(builtMs, sourceMs) {
  if (builtMs === null || builtMs >= sourceMs) return null;
  return 'the cockpit page is older than web/src: run npm --prefix web run build';
}

/**
 * The line that says what the firewall must let in for the cockpit's home network link.
 * @param {string} address the private IPv4 address the page listens on in the home network
 * @param {number} port the port it really listens on
 * @returns {string} a ufw command for the address's /24 and that port
 */
export function firewallLine(address, port) {
  const net = `${address.split('.').slice(0, 3).join('.')}.0/24`;
  return `firewall: let the phone in with  sudo ufw allow from ${net} to any port ${port} proto tcp`;
}

/**
 * The warning for a cockpit port another program (often another factory) has taken.
 * @param {Partial<Pick<Config, 'target' | 'webPort' | 'webHost'>>} cfg
 * @param {{ several?: boolean }} [opts] several: the factory serves several targets, so a target file may not set webPort
 * @returns {string} with webHost set, it also says the home network link then changes on every start
 */
export function portTakenWarning(cfg, { several = false } = {}) {
  const base = `cockpit port ${cfg.webPort} is in use: it runs on a free port instead`;
  if (!cfg.webHost) return base;
  const changes = `${base}, so the home network link changes on every start`;
  if (several) return `${changes}: serve every target from one factory, or set another \`webPort\` in local.mjs`;
  return `${changes}: give this target its own \`webPort\` in targets/${cfg.target}.mjs or local.mjs`;
}

// The polling interval for the start line: "5 min", "30s" or "1m 30s".
export function pollText(sec) {
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60), rest = sec % 60;
  return rest ? `${min}m ${rest}s` : `${min} min`;
}
