// Loaded before every test file (npm test --import): a git identity for the repositories the tests
// make, as CI gives one with git config --global. A machine whose global config names an identity
// only by remote URL (includeIf hasconfig:remote, user.useConfigOnly) has none for a fresh
// repository, and every test that commits there fails. An identity already in the environment wins.
for (const [k, v] of Object.entries({
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
})) process.env[k] ??= v;
