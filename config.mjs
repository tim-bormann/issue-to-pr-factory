// Shared defaults. Each target (targets/<name>.mjs) sets repo and baseBranch and overrides the rest.
export const config = {
  owner: null, // GitHub login whose labels and comments count; gh must be logged in as it. Required: set yours in local.mjs
  ownerName: null, // what the prompts call you; null = your owner login
  remoteUrl: null, // null = https://github.com/<repo>.git
  runDir: null, // null = runs/<target>
  setup: [], // [cmd, [args]] run before the first agent session, confined, with network
  setupHosts: null, // hosts setup may reach on port 443, through the factory's proxy (['registry.npmjs.org']); null = the full network, with a warning
  checks: [], // [cmd, [args]] run before every push, confined, without network
  heldOutChecks: [], // [cmd, [args]] run after checks; '{heldOut}' becomes heldOutDir. Agents never see these tests
  heldOutDir: null, // folder with the held-out tests, outside runs/ (agents can read the run folder)
  testFiles: null, // [cmd, [args]] that runs only the given test files; '{files}' becomes one file. Set: new and changed tests also run on the base's code, and those that pass there are noted in the pull request
  env: {}, // for setup, checks and agent sessions; '{port}' becomes the run's port, '{runDir}' its run folder
  runtimeRead: ['~/.nvm'], // home folders everything may read (the Node install)
  sandboxRead: [], // extra home folders agents, setup and checks may read
  setupWrite: [], // caches setup may write ('{runDir}/…' keeps them per target, never your own)
  privateSources: [], // private git repositories setup takes dependencies from, [{ url, via: 'mirror' | 'token' }] (ADR 0012); from the settings files only, never the page
  setupTokenFile: null, // the file with the read-only token for privateSources via token; usually in local.mjs, since it is about your machine
  protectedFiles: [], protectedDirs: [], testDirs: [],
  testSupport: [], // fakes and contract tests in testDirs agents are asked to extend: lines only added there are a note, not a draft
  pollSec: 300,
  maxParallel: 2,
  confidenceThreshold: 70,
  maxTurns: 150,
  turns: { gate: 30, review: 60, explore: 80, implement: 80 }, // turns per session type; a type not listed gets maxTurns
  commandMaxMin: 20, // the longest time limit an agent may ask for on one command (Claude Code's BASH_MAX_TIMEOUT_MS)
  sessionIdleMin: 25, // a session with no new step for this long is stopped; must be above commandMaxMin, since a running command shows no step
  sessionTimeoutMin: 120, // the outer ceiling for a session that keeps stepping
  maxBudgetUsd: null, // per agent session, Claude Code's estimate; null = no cap. Set yours in local.mjs
  checkTimeoutMin: 15,
  model: 'opus', // explicit: agents ignore ~/.claude/settings.json, and the CLI default (Fable) needs usage credits on Pro
  gateModel: 'sonnet', // the gate only reads and scores; a cheaper model is enough
  simpleModel: 'sonnet', // first draft of simple issues; review and fixes stay on model
  triggers: { explore: 'agent:explore', implement: 'agent:implement', review: 'agent:review', merge: 'agent:merge' },
  states: { inProgress: 'agent:in-progress', needsHuman: 'agent:needs-human', done: 'agent:done' },
};
