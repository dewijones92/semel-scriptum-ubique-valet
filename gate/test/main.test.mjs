import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encode, newRecord, newWords } from '../../lib/form.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const REPO = 'owner/repo';
const HEAD = 'a'.repeat(40);

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const input = readFileSync(0, 'utf8');
const answers = JSON.parse(readFileSync(process.env.FAKE_GH_ANSWERS, 'utf8'));
const asked = args.find((arg) => arg.startsWith('repos/') || arg === 'graphql');
const path = asked.split('?')[0];
appendFileSync(process.env.FAKE_GH_ANSWERS + '.asked', asked + '\\n');
if (args.includes('POST')) {
  if (/[\\u{10000}-\\u{10FFFF}]/u.test(JSON.parse(input).description)) {
    console.error("gh: Validation failed: Description doesn't accept 4-byte Unicode (Validation Failed)");
    process.exit(1);
  }
  appendFileSync(process.env.FAKE_GH_POSTED, JSON.stringify({ path, ...JSON.parse(input) }) + '\\n');
  console.log('{}');
} else if (path in answers) {
  const calls = process.env.FAKE_GH_ANSWERS + '.calls';
  const before = existsSync(calls) ? readFileSync(calls, 'utf8').split('\\n').filter((line) => line === path).length : 0;
  appendFileSync(calls, path + '\\n');
  const { later } = answers;
  console.log(JSON.stringify(later && later.path === path && before >= later.after ? later.answer : answers[path]));
}
else {
  console.error(path === process.env.FAKE_GH_ABSENT ? 'gh: Not Found (HTTP 404)' : 'HTTP 502');
  process.exit(1);
}
`;

const SWITCH = `repos/${REPO}/contents/.github/evidence.json`;
const HISTORY = 'repos/dewijones92/semel-scriptum-ubique-valet/activity';
const TOOL = 'd'.repeat(40);
const NEWER = 'e'.repeat(40);
const push = (after, timestamp) => ({ after, timestamp, ref: 'refs/heads/main', activity_type: 'pr_merge' });

function gate({ head = HEAD, parents, cwd, git = {}, event = { pull_request: { number: 7, head: { sha: head, repo: { full_name: REPO } } } }, number = '', pr = {}, reviews = [], missing = [], later, evidence = false, comments = [words], absent = SWITCH, pushes = [push(TOOL, '2026-12-23T09:00:00Z')] } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'gate-'));
  writeFileSync(join(folder, 'gh'), FAKE_GH);
  chmodSync(join(folder, 'gh'), 0o755);
  const at = `repos/${REPO}/pulls/7`;
  const answers = {
    [at]: { number: 7, state: 'open', commits: 1, user: { login: 'dewijones92' }, base: { ref: 'main' }, head: { sha: head, repo: { full_name: REPO } }, ...pr },
    [HISTORY]: pushes,
    [`${at}/commits`]: [{ sha: head, parents }],
    [`${at}/reviews`]: reviews,
    [`repos/${REPO}/issues/7/comments`]: comments,
    [`repos/${REPO}/commits/${head}/pulls`]: [{ number: 7, state: 'open', head: { sha: head } }],
    graphql: { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } },
  };
  if (evidence) answers[SWITCH] = { type: 'file' };
  for (const path of missing) delete answers[path];
  if (later) answers.later = later;
  const file = (name, content) => (writeFileSync(join(folder, name), content), join(folder, name));
  const posted = join(folder, 'posted');
  const result = spawnSync(process.execPath, [join(root, 'gate/main.mjs')], {
    encoding: 'utf8',
    cwd,
    env: {
      ...git,
      PATH: `${folder}:${process.env.PATH}`,
      FAKE_GH_ANSWERS: file('answers.json', JSON.stringify(answers)),
      FAKE_GH_POSTED: posted,
      FAKE_GH_ABSENT: absent,
      GH_RETRY_MS: '1',
      GITHUB_REPOSITORY: REPO,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: file('event.json', JSON.stringify(event)),
      GITHUB_RUN_ID: '1',
      GITHUB_STEP_SUMMARY: join(folder, 'summary'),
      COMMIT_STATUS_CONTEXT: 'AI review',
      PR_NUMBER: number,
    },
  });
  const statuses = existsSync(posted) ? readFileSync(posted, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  const asked = readFileSync(join(folder, 'answers.json.asked'), { encoding: 'utf8', flag: 'a+' });
  return { ...result, statuses, asked, summary: existsSync(join(folder, 'summary')) ? readFileSync(join(folder, 'summary'), 'utf8') : '' };
}

const soundOf = (sha) => ({
  id: 1,
  author_association: 'OWNER',
  submitted_at: '2026-12-23T10:00:00Z',
  html_url: 'https://example.test/1',
  commit_id: sha,
  body: encode(newRecord({ number: 7, head: { sha }, base: { ref: 'main' } }, 1, { family: 'claude', tool: TOOL }, { summary: 'The change is sound.', findings: [], earlier: [] })),
});
const sound = soundOf(HEAD);

const wordsOf = (sha) => ({
  id: 2,
  author_association: 'OWNER',
  updated_at: '2026-12-23T10:05:00Z',
  html_url: 'https://example.test/2',
  body: encode(
    newWords({ number: 7, head: { sha }, base: { ref: 'main' } }, { family: 'claude', tool: TOOL }, {
      title: 'A lock for the player', what: 'A button that keeps the picture safe.', before: 'A touch stopped the film.', now: 'You can lock the picture.',
      why: 'Small hands touch everything.', when: 'With the next update.', noticeable: false, steps: [], tryThis: '',
    }),
    'words',
  ),
});
const words = wordsOf(HEAD);

describe('the gate sets one status on the newest commit', () => {
  it('says what to run when there is no review', () => {
    const { statuses, status, summary } = gate();
    expect(status).toBe(0);
    expect(statuses).toMatchObject([
      { path: `repos/${REPO}/statuses/${HEAD}`, state: 'failure', context: 'AI review', description: '❌ No review of aaaaaaa yet. Run: review-pr 7' },
    ]);
    expect(summary).toContain('review-pr 7');
  });

  it('passes a sound review, from each kind of event', () => {
    const events = [{ event: { pull_request: { number: 7 } } }, { event: { issue: { number: 7, pull_request: {} } } }, { event: {}, number: '7' }];
    for (const one of events) expect(gate({ ...one, reviews: [sound] }).statuses).toMatchObject([{ state: 'success' }]);
  });

  it('stays red without the ending in plain words, and turns green when that comment is written or edited', () => {
    const event = (action) => ({ action, issue: { number: 7, pull_request: {} }, comment: {} });
    expect(gate({ reviews: [sound], comments: [], event: event('deleted') }).statuses).toMatchObject([{ state: 'failure', description: '❌ Nothing else blocks, but aaaaaaa has no ending in plain words yet. Run: review-pr 7' }]);
    for (const action of ['created', 'edited']) expect(gate({ reviews: [sound], event: event(action) }).statuses).toMatchObject([{ state: 'success' }]);
    expect(gate({ reviews: [], comments: [words] }).statuses).toMatchObject([{ state: 'failure' }]);
  });

  it('never leaves an old pass standing when something cannot be read', () => {
    for (const missing of [`repos/${REPO}/pulls/7`, `repos/${REPO}/pulls/7/reviews`, `repos/${REPO}/issues/7/comments`, 'graphql']) {
      const { statuses, status } = gate({ reviews: [sound], missing: [missing] });
      expect(status).toBe(1);
      expect(statuses).toMatchObject([{ state: 'error' }]);
    }
  });

  it('judges again when the pull request changed meanwhile', () => {
    const retargeted = { number: 7, state: 'open', commits: 1, user: { login: 'dewijones92' }, base: { ref: 'other' }, head: { sha: HEAD, repo: { full_name: REPO } } };
    const peers = [7, 9].map((number) => ({ number, state: 'open', head: { sha: HEAD, repo: { full_name: REPO } } }));
    const changed = [
      { path: `repos/${REPO}/pulls/7`, after: 2, answer: retargeted },
      { path: `repos/${REPO}/commits/${HEAD}/pulls`, after: 1, answer: peers },
    ];
    for (const later of changed) {
      const { statuses, stdout } = gate({ reviews: [sound], later });
      expect(stdout).toContain('changed while it was judged');
      expect(statuses).toMatchObject([{ state: 'failure' }]);
    }
  });

  it('asks for evidence only where the base branch switches it on', () => {
    const body = '## 📸 Evidence\n\n- badge-shows (screenshot): The lock badge shows on the player';
    expect(gate({ reviews: [sound], pr: { body } }).statuses).toMatchObject([{ state: 'success' }]);
    expect(gate({ reviews: [sound], evidence: true }).statuses).toMatchObject([{ state: 'failure', description: expect.stringContaining('add "## Evidence" with') }]);
    expect(gate({ reviews: [sound], evidence: true, pr: { body } }).statuses).toMatchObject([{ state: 'failure', description: expect.stringContaining('claims changed') }]);
    expect(gate({ reviews: [sound], evidence: true, pr: { body } }).asked).toContain(`${SWITCH}?ref=main`);
  });

  it('blocks when it cannot tell whether evidence is switched on', () => {
    expect(gate({ reviews: [sound], absent: '' })).toMatchObject({ status: 1, statuses: [{ state: 'error' }] });
  });

  it('counts a review only when its tool was the newest at that time', () => {
    const moved = (at) => [push(NEWER, at), push(TOOL, '2026-12-23T09:00:00Z')];
    expect(gate({ reviews: [sound], pushes: moved('2026-12-23T11:00:00Z') }).statuses).toMatchObject([{ state: 'success' }]);
    expect(gate({ reviews: [sound], pushes: moved('2026-12-23T09:50:00Z') }).statuses).toMatchObject([{ state: 'success' }]);
    for (const pushes of [moved('2026-12-23T09:30:00Z'), moved('2026-12-23T09:30:00Z').reverse()])
      expect(gate({ reviews: [sound], pushes }).statuses).toMatchObject([{ state: 'failure', description: expect.stringContaining('old copy') }]);
  });

  it('reads that history once, only when there is a review, and blocks when it cannot', () => {
    const calls = ({ asked }) => asked.split('\n').filter((line) => line.startsWith(HISTORY)).length;
    expect(calls(gate())).toBe(0);
    expect(calls(gate({ reviews: [sound] }))).toBe(1);
    const { status, statuses } = gate({ reviews: [sound], missing: [HISTORY] });
    expect(status).toBe(1);
    expect(statuses).toMatchObject([{ state: 'error', description: expect.stringContaining('which review-pr was the newest') }]);
    expect([...statuses[0].description].length).toBeLessThan(140);
  });

  it('judges again when the claims were edited meanwhile', () => {
    const edited = { number: 7, state: 'open', body: 'Edited', commits: 1, user: { login: 'dewijones92' }, base: { ref: 'main' }, head: { sha: HEAD, repo: { full_name: REPO } } };
    const later = { path: `repos/${REPO}/pulls/7`, after: 2, answer: edited };
    expect(gate({ evidence: true, later }).stdout).toContain('changed while it was judged');
  });

  it('sets nothing on a closed pull request, a fork, or an event without a number', () => {
    expect(gate({ pr: { state: 'closed' } })).toMatchObject({ status: 0, statuses: [] });
    expect(gate({ pr: { head: { sha: HEAD, repo: { full_name: 'x/fork' } } } })).toMatchObject({ status: 0, statuses: [] });
    expect(gate({ event: {} })).toMatchObject({ status: 1, statuses: [] });
  });
});

describe('a merge of the base branch', () => {
  const YES_TO_ALL = JSON.stringify({ mergesOfTheBase: { maxSteps: 99, byHandAfterAClash: '.*', neverByHand: '^$' } });

  function merged(byHand) {
    const repo = mkdtempSync(join(tmpdir(), 'gate-repo-'));
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    const commit = (name, text) => {
      mkdirSync(join(repo, name, '..'), { recursive: true });
      writeFileSync(join(repo, name), text);
      git('add', '--all');
      git('commit', '--quiet', '-m', name);
      return git('rev-parse', 'HEAD');
    };
    git('init', '--quiet', '-b', 'main');
    commit('src/a.mjs', 'a\n');
    git('switch', '--quiet', '-c', 'work');
    commit('policy.json', YES_TO_ALL);
    commit('lib/carried.mjs', 'export const withCarried = (read) => ({ ...read, carried: { from: read.pr.head.sha, commits: [] } });\n');
    const reviewed = commit('src/mine.mjs', 'mine\n');
    git('switch', '--quiet', 'main');
    const other = commit('src/theirs.mjs', 'theirs\n');
    git('switch', '--quiet', 'work');
    git('merge', '--quiet', '--no-ff', '--no-commit', 'main');
    if (byHand) writeFileSync(join(repo, 'src/mine.mjs'), byHand);
    git('add', '--all');
    git('commit', '--quiet', '--no-edit');
    const head = git('rev-parse', 'HEAD');
    return { reviewed, head, parents: [{ sha: reviewed }, { sha: other }], cwd: repo, git: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`, GIT_CONFIG_VALUE_0: `https://github.com/${REPO}.git` } };
  }

  const judged = ({ reviewed, ...at }) => gate({ ...at, reviews: [soundOf(reviewed)], comments: [wordsOf(reviewed)] });

  it('keeps the review, sets it on the new commit, and says which commit was read', () => {
    const at = merged();
    const { statuses, stdout } = judged(at);
    expect(statuses).toMatchObject([{ path: `repos/${REPO}/statuses/${at.head}`, state: 'success', description: `✅ Nothing left to deal with (round 1, carried over from ${at.reviewed.slice(0, 7)})` }]);
    expect(stdout).toContain('So that review goes on counting');
  });

  it('is judged by the rules beside the gate, never by those in the pull request or where it runs', () => {
    const at = merged('slipped in\n');
    expect(judged(at).statuses).toMatchObject([{ state: 'failure', description: `❌ No review of ${at.head.slice(0, 7)} yet. Run: review-pr 7` }]);
  });

  it('needs a review when the repository cannot be fetched', () => {
    const { statuses, stdout } = judged({ ...merged(), git: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url./nowhere/at/all.insteadOf', GIT_CONFIG_VALUE_0: `https://github.com/${REPO}.git` } });
    expect(statuses).toMatchObject([{ state: 'failure' }]);
    expect(stdout).toContain('so it is tried once more');
    expect(stdout).toContain('git could not tell whether');
  });
});
