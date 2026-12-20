// A fake `gh` for behaviour tests. It knows exactly the commands lib/github.mjs
// uses and keeps the "GitHub" state in the JSON file named by FAKE_GH_STATE.
// Anything else fails loudly, so a new gh call in the factory breaks the tests.
import { readFileSync, rmSync } from 'node:fs';
import { acquireLock, replaceFile } from './lock.mjs';
import { PULLS_JQ, COMMENTS_JQ } from '../../../lib/github.mjs';
import { OPEN_ISSUES_JQ } from '../../../lib/github.mjs';
import { labelEventsJq } from '../../../lib/github.mjs';
import { issueLabelEventsJq, ISSUE_TITLE_JQ } from '../../../lib/github.mjs';
import { PULL_MERGE_JQ } from '../../../lib/github.mjs';
import { PULLS_AUTHOR_JQ } from '../../../lib/github.mjs';

const argv = process.argv.slice(2);
const file = process.env.FAKE_GH_STATE;
let lock = null; // set while we hold it; process.exit skips finally blocks, so die releases it
const die = (msg, code = 1) => { if (lock) rmSync(lock, { force: true }); process.stderr.write(`${msg}\n`); process.exit(code); };
if (!file) die('fake gh: FAKE_GH_STATE is not set', 2);

// Parse: positional words, -X method, -f/-F key=value (repeatable), --flag value, bare --flags.
const pos = [], fields = [], opt = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-f' || a === '-F') fields.push(argv[++i]);
  else if (a === '-X') opt.method = argv[++i];
  else if (['--jq', '--repo', '--head', '--base', '--title', '--body-file', '--state', '--json'].includes(a)) opt[a.slice(2)] = argv[++i];
  else if (a.startsWith('--')) opt[a.slice(2)] = true;
  else pos.push(a);
}
const field = (k) => fields.filter((f) => f.startsWith(`${k}=`)).map((f) => f.slice(k.length + 1));
const stdin = () => readFileSync(0, 'utf8');
// The label whose events --jq asks for, when it is exactly what listLabelEvents sends; null for any other jq.
const eventsLabel = () => { const q = /\.label\.name == ("(?:[^"\\]|\\.)*")\)/.exec(opt.jq ?? ''); return q && opt.jq === labelEventsJq(JSON.parse(q[1])) ? JSON.parse(q[1]) : null; };
const now = () => new Date().toISOString();

// One writer at a time: the factory runs gh from parallel item runs.
const lockFile = `${file}.lock`;
// Long enough to hold on a busy machine: LOCK_WAIT_MS in world.mjs, written out so each gh call stays light.
try { acquireLock(lockFile, 120_000); lock = lockFile; } catch (e) { die(`fake gh: cannot lock state: ${e.message}`, 2); }
let out = '', code = 0, delay = 0;
try {
  const s = JSON.parse(readFileSync(file, 'utf8'));
  s.calls.push(argv);
  // Several targets in one world: a repo named in s.repos has its own items, numbers and labels, in place of the top ones for this call.
  const repo = opt.repo ?? (/^repos\/([^/]+\/[^/]+)/.exec(pos[1] ?? '')?.[1] || `${field('owner')[0]}/${field('name')[0]}`);
  const own = s.repos?.[repo], top = Object.fromEntries(['items', 'nextNumber', 'repoLabels', 'labelStyles'].map((k) => [k, s[k]]));
  if (own) for (const k of Object.keys(top)) s[k] = own[k];
  // gh run with the bot's folder (GH_CONFIG_DIR) answers and acts as the bot; the person's login comes back before the write.
  const person = s.login;
  if (s.bot && process.env.GH_CONFIG_DIR === s.bot.configDir) s.login = s.bot.login;
  const item = (n) => s.items.find((i) => i.number === Number(n)) ?? die(`fake gh: no item #${n} (HTTP 404)`);
  const url = (repo, n) => `https://github.com/${repo}/pull/${n}`;
  const unsupported = () => die(`fake gh: unsupported command: ${argv.join(' ')}`, 2);
  let m;
  const apiPath = (re) => { m = re.exec(pos[1]); return m; }; // matches the API path and keeps the groups in m

  if (pos[0] === 'api' && pos[1] === 'graphql') {
    delay = s.listDelayMs ?? 0; // slow GitHub, outside the lock
    const query = field('query')[0] ?? '';
    const wanted = field('labels[]');
    const actor = (l) => (l ? { login: l } : null);
    const node = (i) => ({
      number: i.number, title: i.title, body: i.body, lastEditedAt: i.lastEditedAt ?? null, author: actor(i.author),
      labels: { nodes: i.labels.map((name) => ({ name })) },
      timelineItems: { nodes: i.labelEvents.map((e) => ({ createdAt: e.at, actor: actor(e.actor), label: { name: e.label } })) },
      renames: { nodes: (i.renames ?? []).map((e) => ({ createdAt: e.at, actor: actor(e.actor) })) },
      comments: { nodes: i.comments.filter((c) => !c.path).map((c) => ({ author: actor(c.author), body: c.body, createdAt: c.at })) },
      ...(/\bsubIssuesSummary\b/.test(query) ? { url: `https://github.com/${field('owner')[0]}/${field('name')[0]}/issues/${i.number}`, subIssuesSummary: i.subIssues ?? { total: 0, completed: 0 },
        closedByPullRequestsReferences: { nodes: i.pullRequests ?? [] } } : {}),
      // fields: { Priority: 'High', ... }, as the single-select issue field values GitHub gives.
      ...(/\bissueFieldValues\(/.test(query) ? { issueFieldValues: { nodes: Object.entries(i.fields ?? {}).map(([name, value]) => ({ name: value, field: { name } })) } } : {}),
      // assignees: ['dennis-factory'], the logins the issue is assigned to.
      ...(/\bassignees\(/.test(query) ? { assignees: { nodes: (i.assignees ?? []).map((login) => ({ login })) } } : {}),
      ...(/\bblockedBy\(/.test(query) ? { blockedBy: { nodes: (i.blockedBy ?? []).map((n) => ({ number: n, state: s.items.find((x) => x.number === n)?.state ?? 'OPEN', repository: { nameWithOwner: `${field('owner')[0]}/${field('name')[0]}` } })) } } : {}),
      ...(i.kind === 'pr' ? {
        headRefName: i.headRefName, headRepository: i.headRepo ? { nameWithOwner: i.headRepo } : null,
        ...(/\bheadRefOid\b/.test(query) ? { headRefOid: i.headRefOid ?? null } : {}),
        reviews: { nodes: [] },
        reviewThreads: { nodes: i.comments.filter((c) => c.path).map((c) => ({ comments: { nodes: [{ author: actor(c.author), body: c.body, path: c.path, createdAt: c.at }] } })) },
        ...(/\bmergeable\b/.test(query) ? { mergeable: i.mergeable ?? 'MERGEABLE' } : {}),
        ...(/\bautoMergeRequest\b/.test(query) ? { autoMergeRequest: i.autoMerge ? { enabledAt: i.autoMergeAt ?? now() } : null } : {}),
        // ci: { state, failedUrl }, as the poll reads the head commit's checks; a failed one is one check run.
        ...(/\bstatusCheckRollup\b/.test(query) ? { url: url(i.headRepo, i.number), commits: { nodes: [{ commit: { statusCheckRollup: i.ci ? { state: i.ci.state,
          contexts: { nodes: i.ci.failedUrl ? [{ conclusion: 'FAILURE', detailsUrl: i.ci.failedUrl }] : [] } } : null } }] } } : {}),
      } : {}),
    });
    // Pages like GitHub: at most `first:` nodes, starting after the cursor (here: how many came before).
    const connection = (name, kind) => {
      const args = new RegExp(`\\b${name}\\(([^)]*)\\)`).exec(query);
      if (!args) return undefined;
      const first = Number(/first:\s*(\d+)/.exec(args[1])?.[1] ?? 100);
      const start = /after:/.test(args[1]) ? Number(field('after')[0] ?? 0) : 0;
      // Without a labels: argument (the conflicts query), every open one.
      const labelled = (i) => !/labels:/.test(args[1]) || i.labels.some((l) => wanted.includes(l));
      const all = s.items.filter((i) => i.kind === kind && i.state === 'OPEN' && labelled(i));
      const nodes = all.slice(start, start + first).map(node);
      return { pageInfo: { hasNextPage: start + nodes.length < all.length, endCursor: String(start + nodes.length) }, nodes };
    };
    out = JSON.stringify({ data: { repository: { issues: connection('issues', 'issue'), pullRequests: connection('pullRequests', 'pr') } } });
  } else if (pos[0] === 'api' && pos[1] === 'user') {
    out = s.login;
  } else if (pos[0] === 'api' && apiPath(/^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/labels(?:\/(.+))?$/)) {
    const i = item(m[1]);
    if (opt.method === 'POST') {
      for (const l of field('labels[]')) if (!i.labels.includes(l)) { i.labels.push(l); i.labelEvents.push({ label: l, actor: s.login, at: now() }); }
    } else if (opt.method === 'DELETE') {
      const l = decodeURIComponent(m[2]);
      if (s.removeLabelError) die(s.removeLabelError); // GitHub refuses, not with a 404
      if (!i.labels.includes(l)) die('gh: Label does not exist (HTTP 404)');
      i.labels = i.labels.filter((x) => x !== l);
      i.labelRemovals = [...(i.labelRemovals ?? []), { label: l, actor: s.login, at: now() }]; // for listLabelEvents
    } else unsupported();
  } else if (pos[0] === 'api' && opt.method === 'POST' && apiPath(/^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/)) {
    item(m[1]).comments.push({ author: s.login, body: stdin(), at: now() });
  } else if (pos[0] === 'api' && opt.method === 'PATCH' && apiPath(/^repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/)) {
    item(m[1]).body = stdin();
  } else if (pos[0] === 'api' && !opt.method && opt.jq === '.state' && apiPath(/^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/)) {
    out = item(m[1]).state === 'OPEN' ? 'open' : 'closed';
  } else if (pos[0] === 'api' && /^repos\/[^/]+\/[^/]+\/labels$/.test(pos[1]) && opt.jq === '.[].name' && !opt.method) {
    out = (s.repoLabels ?? []).join('\n');
  } else if (pos[0] === 'api' && opt.method === 'POST' && /^repos\/[^/]+\/[^/]+\/labels$/.test(pos[1])) {
    s.repoLabels = [...(s.repoLabels ?? []), field('name')[0]];
    s.labelStyles ??= {};
    s.labelStyles[field('name')[0]] = { color: field('color')[0], description: field('description')[0] };
  } else if (pos[0] === 'api' && !opt.method && opt.paginate && opt.jq === PULLS_JQ && /^repos\/[^/]+\/[^/]+\/pulls\?state=all&per_page=100$/.test(pos[1])) {
    out = s.items.filter((i) => i.kind === 'pr').map((i) => JSON.stringify({ number: i.number, ref: i.headRefName, repo: i.headRepo ?? null,
      state: i.state === 'OPEN' ? 'open' : 'closed', merged: i.state === 'MERGED', at: i.createdAt ?? now(),
      mergedAt: i.state === 'MERGED' ? (i.mergedAt ?? now()) : null, title: i.title, body: i.body ?? null })).join('\n');
    // GitHub's draft flag, which the cockpit's stats read.
    out = out.split('\n').filter(Boolean).map((l) => JSON.stringify({ ...JSON.parse(l), draft: !!item(JSON.parse(l).number).isDraft })).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.paginate && opt.jq === PULLS_AUTHOR_JQ && /^repos\/[^/]+\/[^/]+\/pulls\?state=all&per_page=100$/.test(pos[1])) {
    // As PULLS_JQ, with who opened each pull request.
    out = s.items.filter((i) => i.kind === 'pr').map((i) => JSON.stringify({ number: i.number, author: i.author, ref: i.headRefName, repo: i.headRepo ?? null,
      state: i.state === 'OPEN' ? 'open' : 'closed', merged: i.state === 'MERGED', at: i.createdAt ?? now(),
      mergedAt: i.state === 'MERGED' ? (i.mergedAt ?? now()) : null, title: i.title, body: i.body ?? null, draft: !!i.isDraft })).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.paginate && opt.jq === COMMENTS_JQ && /^repos\/[^/]+\/[^/]+\/issues\/comments\?per_page=100$/.test(pos[1])) {
    // Review comments (with a path) live elsewhere on GitHub, so this list leaves them out.
    out = s.items.flatMap((i) => i.comments.filter((c) => !c.path).map((c) => JSON.stringify({ author: c.author, body: c.body, at: c.at, on: i.number }))).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.paginate && opt.jq === OPEN_ISSUES_JQ && /^repos\/[^/]+\/[^/]+\/issues\?state=open&per_page=100$/.test(pos[1])) {
    out = s.items.filter((i) => i.kind === 'issue' && i.state === 'OPEN').map((i) => i.number).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.jq === '.[].number' && apiPath(/^repos\/[^/]+\/[^/]+\/issues\?state=closed&labels=([^&]+)&per_page=(\d+)$/)) {
    // Closed issues and pull requests (merged ones too) with the label: the first page, newest first.
    const l = decodeURIComponent(m[1]);
    out = s.items.filter((i) => i.state !== 'OPEN' && i.labels.includes(l)).sort((a, b) => b.number - a.number).slice(0, Number(m[2])).map((i) => i.number).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.paginate && /^repos\/[^/]+\/[^/]+\/issues\/events\?per_page=100$/.test(pos[1]) && eventsLabel() !== null) {
    // The repo's issue events of one label: each add from labelEvents, each removal from labelRemovals, oldest first.
    const label = eventsLabel();
    out = s.items.flatMap((i) => [
      ...i.labelEvents.filter((e) => e.label === label).map((e) => ({ issue: i.number, event: 'labeled', at: e.at })),
      ...(i.labelRemovals ?? []).filter((e) => e.label === label).map((e) => ({ issue: i.number, event: 'unlabeled', at: e.at })),
      // Each close and reopen from stateEvents, whatever the label.
      ...(i.stateEvents ?? []).map((e) => ({ issue: i.number, event: e.event, at: e.at })),
    ]).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((e) => JSON.stringify(e)).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.paginate && opt.jq === COMMENTS_JQ && apiPath(/^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments\?per_page=100$/)) {
    // One item's comments; review comments (with a path) live elsewhere on GitHub.
    const i = item(m[1]);
    out = i.comments.filter((c) => !c.path).map((c) => JSON.stringify({ author: c.author, body: c.body, at: c.at, on: i.number })).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.paginate && apiPath(/^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/events\?per_page=100$/)) {
    // One item's events of one label, oldest first; the jq must be exactly what listIssueLabelEvents sends.
    const q = /\.label\.name == ("(?:[^"\\]|\\.)*")\)/.exec(opt.jq ?? '');
    if (!q || opt.jq !== issueLabelEventsJq(JSON.parse(q[1]))) unsupported();
    const label = JSON.parse(q[1]), i = item(m[1]);
    out = [
      ...i.labelEvents.filter((e) => e.label === label).map((e) => ({ event: 'labeled', at: e.at })),
      ...(i.labelRemovals ?? []).filter((e) => e.label === label).map((e) => ({ event: 'unlabeled', at: e.at })),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((e) => JSON.stringify(e)).join('\n');
  } else if (pos[0] === 'api' && !opt.method && opt.jq === ISSUE_TITLE_JQ && apiPath(/^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/)) {
    // GitHub's issues API gives pull requests too; the jq leaves them out.
    const i = item(m[1]);
    out = i.kind === 'issue' ? JSON.stringify(i.title) : '';
  } else if (pos[0] === 'api' && !opt.method && opt.jq === PULL_MERGE_JQ && apiPath(/^repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/)) {
    // When and by whom a pull request was merged; mergedBy on the item, else the fake's login.
    const i = item(m[1]);
    if (i.kind !== 'pr') die(`fake gh: #${i.number} is not a pull request (HTTP 404)`);
    const merged = i.state === 'MERGED';
    out = JSON.stringify({ mergedAt: merged ? (i.mergedAt ?? now()) : null, mergedBy: merged ? (i.mergedBy ?? s.login) : null });
  } else if (pos[0] === 'api' && !opt.method && opt.jq === '.full_name' && apiPath(/^repos\/([^/]+\/[^/]+)$/)) {
    // The repo's full name; `repoMissing: true` in the state is a repo GitHub does not have or the token cannot see.
    if (s.repoMissing) die('gh: Not Found (HTTP 404)');
    out = m[1];
  } else if (pos[0] === 'pr' && pos[1] === 'list' && opt.state === 'merged' && !opt.head) {
    // The newest merged pull requests, as `--limit n` asks; newest first, as gh lists them. Review comments (with a path) are not comments here.
    const limit = Number(argv[argv.indexOf('--limit') + 1]);
    if (!(limit > 0)) unsupported();
    const prs = s.items.filter((i) => i.kind === 'pr' && i.state === 'MERGED').sort((a, b) => b.number - a.number).slice(0, limit);
    const shown = { number: (i) => i.number, headRefName: (i) => i.headRefName, isCrossRepository: (i) => (i.headRepo ?? opt.repo) !== opt.repo,
      mergeCommit: (i) => ({ oid: i.mergeCommit ?? `merge${i.number}0000000000` }), mergedAt: (i) => i.mergedAt ?? now(),
      comments: (i) => i.comments.filter((c) => !c.path).map((c) => ({ author: { login: c.author }, body: c.body, createdAt: c.at })) };
    out = JSON.stringify(prs.map((i) => Object.fromEntries(opt.json.split(',').map((k) => [k, (shown[k] ?? unsupported)(i)]))));
  } else if (pos[0] === 'pr' && pos[1] === 'list' && opt.json.split(',').includes('isCrossRepository')) {
    // isCrossRepository: the head is in another repo, a fork. An item without headRepo counts as the repo's own.
    const keys = opt.json.split(',');
    const cross = (i) => (i.headRepo ?? opt.repo) !== opt.repo;
    const prs = s.items.filter((i) => i.kind === 'pr' && i.headRefName === opt.head && (opt.state === 'all' || i.state === 'OPEN'));
    out = JSON.stringify(prs.map((i) => Object.fromEntries(keys.map((k) => [k, k === 'url' ? url(i.headRepo, i.number) : k === 'isCrossRepository' ? cross(i) : i[k]]))));
  } else if (pos[0] === 'pr' && pos[1] === 'list') {
    const keys = opt.json.split(',');
    const prs = s.items.filter((i) => i.kind === 'pr' && i.headRefName === opt.head && (opt.state === 'all' || i.state === 'OPEN'));
    out = JSON.stringify(prs.map((i) => Object.fromEntries(keys.map((k) => [k, k === 'url' ? url(i.headRepo, i.number) : i[k]]))));
  } else if (pos[0] === 'pr' && pos[1] === 'create') {
    const n = s.nextNumber++;
    s.items.push({ number: n, kind: 'pr', title: opt.title, body: stdin(), author: s.login, state: 'OPEN', labels: [], labelEvents: [],
      comments: [], headRefName: opt.head, headRepo: opt.repo, baseRefName: opt.base, isDraft: !!opt.draft });
    out = url(opt.repo, n);
  } else if (pos[0] === 'pr' && pos[1] === 'view' && opt.json === 'additions,deletions') {
    const i = item(pos[2]);
    out = JSON.stringify({ additions: i.additions ?? 0, deletions: i.deletions ?? 0 });
  } else if (pos[0] === 'pr' && pos[1] === 'view' && opt.json === 'body') {
    out = JSON.stringify({ body: item(pos[2]).body });
  } else if (pos[0] === 'pr' && pos[1] === 'merge' && opt.squash && opt.auto) {
    const i = item(pos[2]);
    if (s.autoMergeAllowed === false) die('GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)');
    i.autoMerge = 'squash';
  } else if (pos[0] === 'pr' && pos[1] === 'merge' && opt['disable-auto']) {
    delete item(pos[2]).autoMerge;
  } else if (pos[0] === 'pr' && pos[1] === 'ready') {
    item(pos[2]).isDraft = !!opt.undo;
  } else if (pos[0] === 'issue' && pos[1] === 'list' && opt.state === 'all' && opt.json === 'number,title' && Number(argv[argv.indexOf('--limit') + 1]) > 0) {
    // Every issue's title, open or closed, newest first, as `--limit n` asks; gh lists no pull requests here.
    const limit = Number(argv[argv.indexOf('--limit') + 1]);
    out = JSON.stringify(s.items.filter((i) => i.kind === 'issue').sort((a, b) => b.number - a.number).slice(0, limit).map((i) => ({ number: i.number, title: i.title })));
  } else unsupported();

  s.login = person;
  if (own) for (const k of Object.keys(top)) { own[k] = s[k]; s[k] = top[k]; }
  replaceFile(file, JSON.stringify(s, null, 1)); // readers never see a half-written file
} finally { rmSync(lockFile, { force: true }); }
if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
if (out) process.stdout.write(`${out}\n`);
process.exit(code);
