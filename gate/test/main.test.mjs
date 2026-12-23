import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BadInput,
  decide,
  eventHead,
  excludedBy,
  exclusionsFrom,
  nothingToReview,
  peersOnHead,
  prNumbersFromEvent,
} from '../reviewed.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, '..', 'main.mjs');
const WORKFLOW = join(here, '..', '..', '.github', 'workflows', 'ai-review.yml');
const ACTION = join(here, '..', 'action.yml');
const REPO = 'owner/repo';
const HEAD = 'a'.repeat(40);
const OLDER = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const NEW_BASE = 'e'.repeat(40);
const CONTEXT = 'AI review';
const JUDGING = '⏳ Judging whether CodeRabbit has reviewed';
const NOW = new Date('2026-12-18T10:00:00Z');

const FULL_REVIEW =
  '**Actionable comments posted: 1**\n\n<!-- actionable-findings-layout:v1 -->\n\n<details>\n<summary>Nitpick comments (1)</summary>\n</details>\n\n## Review comments\n\n...';
const REPLY =
  '<!-- coderabbit-ai-generated:v1 -->\n\n<details>\n<summary>Analysis chain</summary>\n</details>';
const COMPLETED = 'Result: Success - Review completed';

function pr({
  author = 'dewijones92',
  head = HEAD,
  headRepo = REPO,
  state = 'open',
  commits,
  base = BASE,
  number = 7,
} = {}) {
  return {
    number,
    state,
    user: { login: author },
    head: { sha: head, repo: headRepo ? { full_name: headRepo } : null },
    base: { sha: base },
    ...(commits === undefined ? {} : { commits }),
  };
}

function onHead(number, head = HEAD, state = 'open') {
  return { number, state, head: { sha: head } };
}

function entries(...names) {
  return names.map((filename) => ({ filename }));
}

function review(
  commit,
  { login = 'coderabbitai[bot]', state = 'COMMENTED', body = FULL_REVIEW } = {},
) {
  return { id: 1, user: { login }, commit_id: commit, state, body, submitted_at: '2026-12-18T09:00:00Z' };
}

function minutesAgo(minutes) {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function check({
  status = 'completed',
  conclusion = 'success',
  title = 'Finished',
  summary = COMPLETED,
  app = 'coderabbitai',
  started = 1,
  created,
} = {}) {
  return {
    id: 1,
    name: 'CodeRabbit',
    status,
    conclusion,
    app: { slug: app },
    output: { title, summary },
    started_at: started === null ? null : minutesAgo(started),
    created_at: created === undefined ? null : minutesAgo(created),
  };
}

function commitBy(login, sha = HEAD, { committer = 'web-flow', verified = true } = {}) {
  return {
    sha,
    author: login ? { login } : null,
    committer: { login: committer },
    commit: { verification: { verified } },
  };
}

function judged({
  pull = pr(),
  reviews = [],
  runs = [],
  commits = [],
  pendingMinutes,
  sharedWith,
} = {}) {
  return decide(pull, reviews, runs, commits, NOW, pendingMinutes, sharedWith, ['dependabot[bot]', 'renovate[bot]']);
}

describe('the AI review gate decides from CodeRabbit evidence on the head commit', () => {
  it('passes a full CodeRabbit review on the head', () => {
    expect(judged({ reviews: [review(HEAD)] })[0]).toBe('success');
  });

  it('does not count a CodeRabbit chat reply stamped with the head, as happened on PR 18', () => {
    const [state, description, reason] = judged({ reviews: [review(HEAD, { body: REPLY })] });
    expect(state).toBe('failure');
    expect(description).toContain('@coderabbitai review');
    expect(reason).toContain('lack its full-review markers');
  });

  it('fails a review of an older commit only', () => {
    expect(judged({ reviews: [review(OLDER)] })[0]).toBe('failure');
  });

  it('does not count a review on the head by someone else', () => {
    expect(judged({ reviews: [review(HEAD, { login: 'dewijones92' })] })[0]).toBe('failure');
  });

  it('passes a successful CodeRabbit check saying Review completed', () => {
    expect(judged({ runs: [check()] })[0]).toBe('success');
  });

  it('does not count a successful check that says nothing of a completed review', () => {
    expect(judged({ runs: [check({ summary: 'Result: Success' })] })[0]).toBe('failure');
  });

  it('never counts a skipped check, whatever its text', () => {
    expect(judged({ runs: [check({ conclusion: 'skipped' })] })[0]).toBe('failure');
  });

  it('never counts a rate-limited (neutral) check, whatever its text', () => {
    const limited = check({ conclusion: 'neutral', summary: `Review rate limited. ${COMPLETED}` });
    expect(judged({ runs: [limited] })[0]).toBe('failure');
  });

  it('does not count a check from another app', () => {
    expect(judged({ runs: [check({ app: 'someone-else' })] })[0]).toBe('failure');
  });

  it('is pending while a CodeRabbit check is running', () => {
    const running = check({ status: 'in_progress', conclusion: null, started: 5 });
    expect(judged({ runs: [running] })[0]).toBe('pending');
  });

  it('waits for an unfinished check only for its first 30 minutes, then fails', () => {
    const young = check({ status: 'in_progress', conclusion: null, started: 30 });
    const old = check({ status: 'in_progress', conclusion: null, started: 31 });
    expect(judged({ runs: [young] })[0]).toBe('pending');
    const [state, , reason] = judged({ runs: [old] });
    expect(state).toBe('failure');
    expect(reason).toContain('taken as abandoned');
  });

  it('dates a queued check from created_at, and fails one of unknown age', () => {
    const queued = check({ status: 'queued', conclusion: null, started: null, created: 2 });
    const unknown = check({ status: 'queued', conclusion: null, started: null });
    expect(judged({ runs: [queued] })[0]).toBe('pending');
    expect(judged({ runs: [unknown] })[0]).toBe('failure');
  });

  it('can be told how long to wait for an unfinished check', () => {
    const running = check({ status: 'in_progress', conclusion: null, started: 10 });
    expect(judged({ runs: [running], pendingMinutes: 5 })[0]).toBe('failure');
  });

  it('lets a finished check win over one still running', () => {
    const running = check({ status: 'in_progress', conclusion: null });
    expect(judged({ runs: [running, check()] })[0]).toBe('success');
  });

  it('exempts a Dependabot PR only when Dependabot wrote every commit and all were read', () => {
    const pull = pr({ author: 'dependabot[bot]', commits: 1 });
    expect(judged({ pull, commits: [commitBy('dependabot[bot]')] })[0]).toBe('success');
    const [carried, , why] = judged({
      pull: pr({ author: 'dependabot[bot]', commits: 2 }),
      commits: [commitBy('dependabot[bot]'), commitBy('dewijones92')],
    });
    expect(carried).toBe('failure');
    expect(why).toContain('dewijones92');
    const [unread, , whyUnread] = judged({
      pull: pr({ author: 'dependabot[bot]', commits: 300 }),
      commits: [commitBy('dependabot[bot]')],
    });
    expect(unread).toBe('failure');
    expect(whyUnread).toContain('cannot be checked');
    expect(judged({ pull: pr({ author: 'dependabot[bot]', commits: 0 }) })[0]).toBe('failure');
  });

  it('does not exempt a bot commit that somebody else amended or that is not signed', () => {
    const pull = pr({ author: 'renovate[bot]', commits: 1 });
    for (const change of [{ committer: 'dewijones92' }, { verified: false }]) {
      const [state, , why] = judged({ pull, commits: [commitBy('renovate[bot]', HEAD, change)] });
      expect(state).toBe('failure');
      expect(why).toContain('someone may have changed them');
    }
  });

  it('does not exempt Dependabot commits that end somewhere other than the head', () => {
    const [state, , why] = judged({
      pull: pr({ author: 'dependabot[bot]', commits: 2 }),
      commits: [commitBy('dependabot[bot]'), commitBy('dependabot[bot]', OLDER)],
    });
    expect(state).toBe('failure');
    expect(why).toContain('the commits read end at bbbbbbb, not the head aaaaaaa');
  });

  it('does not exempt a Dependabot PR sharing its head with another open PR', () => {
    const pull = pr({ author: 'dependabot[bot]', commits: 1 });
    const commits = [commitBy('dependabot[bot]')];
    const [state, , why] = judged({ pull, commits, sharedWith: [12] });
    expect(state).toBe('failure');
    expect(why).toContain('but open PR(s) [12] share this head commit');
    expect(judged({ pull, commits, sharedWith: [12], reviews: [review(HEAD)] })[0]).toBe('success');
  });

  it('exempts no other bot', () => {
    const [state, , why] = judged({
      pull: pr({ author: 'other[bot]', commits: 1 }),
      commits: [commitBy('other[bot]')],
    });
    expect(state).toBe('failure');
    expect(why).toContain('author=other[bot];');
  });
});

describe('shared heads and the head an event names', () => {
  it('counts as peers only the other open PRs whose head is this commit', () => {
    const found = [onHead(7), onHead(12), onHead(9), onHead(3, HEAD, 'closed'), onHead(5, OLDER)];
    expect(peersOnHead(found, 7, HEAD)).toEqual([9, 12]);
  });

  it("takes the head from a pull request event on this repo's open PR, and from no other", () => {
    const event = (pull) => ({
      pull_request: {
        number: 7,
        state: 'open',
        head: { sha: HEAD, repo: { full_name: REPO } },
        ...pull,
      },
    });
    expect(eventHead('pull_request', event({}), REPO, 7)).toBe(HEAD);
    expect(eventHead('pull_request_review', event({}), REPO, 7)).toBe(HEAD);
    expect(eventHead('pull_request', event({ state: 'closed' }), REPO, 7)).toBeNull();
    expect(eventHead('pull_request', event({ number: 8 }), REPO, 7)).toBeNull();
    const fork = event({ head: { sha: HEAD, repo: { full_name: 'someone/fork' } } });
    expect(eventHead('pull_request', fork, REPO, 7)).toBeNull();
    expect(eventHead('workflow_dispatch', {}, REPO, 7)).toBeNull();
  });

  it('takes the head from a check run only for a PR it lists from this repo', () => {
    const listed = (url) => ({
      check_run: { pull_requests: [{ number: 7, head: { sha: HEAD, repo: { url } } }] },
    });
    const ours = listed(`https://api.github.com/repos/${REPO}`);
    expect(eventHead('check_run', ours, REPO, 7)).toBe(HEAD);
    expect(eventHead('check_run', ours, REPO, 8)).toBeNull();
    const theirs = listed('https://api.github.com/repos/someone/fork');
    expect(eventHead('check_run', theirs, REPO, 7)).toBeNull();
  });
});

describe('path filters', () => {
  const real = ['**/pnpm-lock.yaml', 'apps/web/public/piano/**'];

  it("reads only the config's ! entries", () => {
    expect(
      exclusionsFrom({ reviews: { path_filters: ['!**/pnpm-lock.yaml', 'src/**', 3] } }),
    ).toEqual(['**/pnpm-lock.yaml']);
    expect(exclusionsFrom(null)).toEqual([]);
    expect(exclusionsFrom({ reviews: { path_filters: 'nope' } })).toEqual([]);
  });

  it('matches globs the way minimatch does for the plain forms', () => {
    expect(excludedBy('pnpm-lock.yaml', real)).toBe('**/pnpm-lock.yaml');
    expect(excludedBy('apps/web/pnpm-lock.yaml', real)).toBe('**/pnpm-lock.yaml');
    expect(excludedBy('apps/web/public/piano/C4.mp3', real)).toBe('apps/web/public/piano/**');
    expect(excludedBy('apps/web/public/piano.json', real)).toBeNull();
    expect(excludedBy('a/b.ts', ['*.ts'])).toBeNull();
    expect(excludedBy('b.ts', ['*.ts'])).toBe('*.ts');
    expect(excludedBy('ab.ts', ['a?.ts'])).toBe('a?.ts');
    expect(excludedBy('a.b', ['a.c'])).toBeNull();
  });

  it('passes a PR whose every file is filtered out, and no other', () => {
    expect(nothingToReview(entries('pnpm-lock.yaml'), real, 'src')[0]).toBe(true);
    expect(nothingToReview(entries('pnpm-lock.yaml', 'apps/web/src/a.ts'), real, 'src')[0]).toBe(
      false,
    );
    expect(nothingToReview([], real, 'src')[0]).toBe(false);
    expect(nothingToReview(entries(...Array(1000).fill('pnpm-lock.yaml')), real, 'src')[0]).toBe(
      false,
    );
  });

  it('needs a review for a file moved from a reviewed path into an excluded one', () => {
    const moved = [
      {
        filename: 'apps/web/public/piano/metronome.ts',
        previous_filename: 'apps/web/src/metronome.ts',
      },
    ];
    const [skipped, why] = nothingToReview(moved, real, 'src');
    expect(skipped).toBe(false);
    expect(why).toContain(
      "1 of 2 changed path(s) left to review, first 'apps/web/src/metronome.ts' (1 rename(s)",
    );
  });

  it('still filters out a rename between excluded paths', () => {
    const moved = [
      {
        filename: 'apps/web/public/piano/C5.mp3',
        previous_filename: 'apps/web/public/piano/C4.mp3',
      },
    ];
    expect(nothingToReview(moved, real, 'src')[0]).toBe(true);
  });
});

describe('which pull requests an event judges', () => {
  it('judges the PR of a pull_request or review event', () => {
    expect(prNumbersFromEvent('pull_request', { pull_request: { number: 7 } }, '').numbers).toEqual(
      [7],
    );
    expect(
      prNumbersFromEvent('pull_request_review', { pull_request: { number: 7 } }, '').numbers,
    ).toEqual([7]);
  });

  it('judges the PRs a CodeRabbit check run names, and ignores other apps', () => {
    const named = { check_run: { app: { slug: 'coderabbitai' }, pull_requests: [{ number: 7 }] } };
    expect(prNumbersFromEvent('check_run', named, '').numbers).toEqual([7]);
    const other = {
      check_run: { app: { slug: 'github-actions' }, pull_requests: [{ number: 7 }] },
    };
    expect(prNumbersFromEvent('check_run', other, '').numbers).toEqual([]);
    const unnamed = {
      check_run: { app: { slug: 'coderabbitai' }, head_sha: HEAD, pull_requests: [] },
    };
    expect(prNumbersFromEvent('check_run', unnamed, '').lookupHead).toBe(HEAD);
  });

  it('takes a dispatched PR number only when written plainly', () => {
    expect(prNumbersFromEvent('workflow_dispatch', {}, '7').numbers).toEqual([7]);
    expect(prNumbersFromEvent('workflow_dispatch', {}, '').numbers).toEqual([]);
    for (const odd of ['007', '+7', ' 7', '7.0', '٧'])
      expect(() => prNumbersFromEvent('workflow_dispatch', {}, odd)).toThrow(BadInput);
  });
});

function fakeTools(routes, yqJson) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-'));
  writeFileSync(join(dir, 'routes.json'), JSON.stringify(routes));
  writeFileSync(
    join(dir, 'gh'),
    `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const here = path.dirname(fs.realpathSync(process.argv[1]));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify(args) + '\\n');
if (args[1] === 'graphql') {
  const known = JSON.parse(fs.readFileSync(path.join(here, 'routes.json'), 'utf8')).graphql ?? [];
  if (known === 'fail') { process.stderr.write('HTTP 502: Bad Gateway (graphql)\\n'); process.exit(1); }
  const start = Number((args.find((a) => a.startsWith('after=')) ?? 'after=0').slice(6));
  const reviewThreads = { nodes: known.slice(start, start + 100), pageInfo: { hasNextPage: known.length > start + 100, endCursor: String(start + 100) } };
  process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads } } } }));
  process.exit(0);
}
const method = args[args.indexOf('-X') + 1];
const target = args[args.indexOf('-X') + 2];
const routes = JSON.parse(fs.readFileSync(path.join(here, 'routes.json'), 'utf8'));
const key = target in routes ? target : target.split('?')[0];
if (method === 'POST') {
  if (routes['POST ' + key] === 'fail') { process.stderr.write('HTTP 403: Resource not accessible by integration\\n'); process.exit(1); }
  if (args.some((a) => a.startsWith('description=') && /[\\u{10000}-\\u{10FFFF}]/u.test(a))) { process.stderr.write("HTTP 422: Description doesn't accept 4-byte Unicode\\n"); process.exit(1); }
  process.stdout.write('{}');
  process.exit(0);
}
if (!(key in routes) && /\\/issues\\/[0-9]+\\/comments$/.test(key)) { process.stdout.write('[]'); process.exit(0); }
if (!(key in routes)) { process.stderr.write('HTTP 404: Not Found (' + key + ')\\n'); process.exit(1); }
let answer = routes[key];
if (answer && answer.__sequence__) {
  const countsFile = path.join(here, 'counts.json');
  const counts = fs.existsSync(countsFile) ? JSON.parse(fs.readFileSync(countsFile, 'utf8')) : {};
  const seen = counts[key] ?? 0;
  counts[key] = seen + 1;
  fs.writeFileSync(countsFile, JSON.stringify(counts));
  answer = answer.__sequence__[Math.min(seen, answer.__sequence__.length - 1)];
}
if (answer && answer.__pages__) {
  const page = Number(new URLSearchParams(target.split('?')[1] ?? '').get('page') ?? '1');
  answer = answer.__pages__[page - 1] ?? [];
}
if (answer === 'fail') { process.stderr.write('HTTP 502: Bad Gateway (' + key + ')\\n'); process.exit(1); }
process.stdout.write(JSON.stringify(answer));
`,
  );
  writeFileSync(
    join(dir, 'yq'),
    `#!${process.execPath}
process.stdout.write(${JSON.stringify(JSON.stringify(yqJson ?? null))});
`,
  );
  chmodSync(join(dir, 'gh'), 0o755);
  chmodSync(join(dir, 'yq'), 0o755);
  return dir;
}

function runGate({ routes, yqJson, eventName = 'pull_request', event, env = {} }) {
  const dir = fakeTools(routes, yqJson);
  const eventFile = join(dir, 'event.json');
  writeFileSync(
    eventFile,
    JSON.stringify(event ?? { action: 'synchronize', pull_request: { number: 7 } }),
  );
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_')),
  );
  let code = 0;
  let stdout = '';
  try {
    stdout = execFileSync(process.execPath, [SCRIPT], {
      encoding: 'utf8',
      env: {
        ...base,
        PATH: `${dir}:${process.env['PATH'] ?? ''}`,
        GITHUB_REPOSITORY: REPO,
        GITHUB_EVENT_NAME: eventName,
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_RUN_ID: '99',
        COMMIT_STATUS_CONTEXT: CONTEXT,
        ...env,
      },
    });
  } catch (error) {
    code = error.status;
    stdout = String(error.stdout);
  }
  const callsFile = join(dir, 'calls.jsonl');
  const calls = existsSync(callsFile)
    ? readFileSync(callsFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
  const posts = calls
    .filter((c) => c.includes('POST'))
    .map((c) => ({
      path: c.find((a) => a.startsWith('repos/')),
      ...Object.fromEntries(
        c.flatMap((a, i) => (c[i - 1] === '-f' ? [a.split(/=(.*)/s).slice(0, 2)] : [])),
      ),
    }));
  const judging = posts.filter((p) => p.description.startsWith(JUDGING));
  const verdicts = posts.filter((p) => !p.description.startsWith(JUDGING));
  return { code, stdout, calls, posts, judging, verdicts };
}

function routesFor({
  pull = pr(),
  reviews = [],
  runs = [],
  files = ['apps/web/src/a.ts'],
  config = true,
} = {}) {
  return {
    [`repos/${REPO}/pulls/7`]: pull,
    [`repos/${REPO}/pulls/7/reviews`]: reviews,
    [`repos/${REPO}/commits/${pull.head.sha}/check-runs`]: { check_runs: runs },
    [`repos/${REPO}/commits/${pull.head.sha}/pulls`]: [onHead(7, pull.head.sha)],
    [`repos/${REPO}/pulls/7/commits`]: [commitBy('dependabot[bot]', pull.head.sha)],
    [`repos/${REPO}/pulls/7/files`]: entries(...files),
    ...(config
      ? {
          [`repos/${REPO}/contents/.coderabbit.yaml?ref=${pull.base.sha}`]: {
            content: 'cmV2aWV3czoge30K',
          },
        }
      : {}),
  };
}

function pullEvent(action = 'synchronize', head = HEAD) {
  return {
    action,
    pull_request: { number: 7, state: 'open', head: { sha: head, repo: { full_name: REPO } } },
  };
}

const CONFIG_JSON = { reviews: { path_filters: ['!**/pnpm-lock.yaml'] } };

describe('the gate script posts the AI review status', () => {
  it('posts success on the head with the context the ruleset requires', () => {
    const { code, posts } = runGate({ routes: routesFor({ reviews: [review(HEAD)] }) });
    expect(code).toBe(0);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toMatchObject({
      path: `repos/${REPO}/statuses/${HEAD}`,
      state: 'pending',
      description: `${JUDGING} aaaaaaa`,
    });
    expect(posts[1]).toMatchObject({
      path: `repos/${REPO}/statuses/${HEAD}`,
      state: 'success',
      context: CONTEXT,
      target_url: `https://github.com/${REPO}/actions/runs/99`,
    });
    expect(posts[1].description.length).toBeLessThanOrEqual(140);
  });

  it('posts failure saying what to do when nothing counts', () => {
    const { verdicts } = runGate({ routes: routesFor(), yqJson: CONFIG_JSON });
    expect(verdicts[0]).toMatchObject({ state: 'failure' });
    expect(verdicts[0].description).toContain('@coderabbitai review');
  });

  it("passes a PR whose every file is filtered by the BASE commit's config", () => {
    const { verdicts, calls } = runGate({
      routes: routesFor({ files: ['pnpm-lock.yaml'] }),
      yqJson: CONFIG_JSON,
    });
    expect(verdicts[0]).toMatchObject({ state: 'success' });
    expect(
      calls.some((c) => c.includes(`repos/${REPO}/contents/.coderabbit.yaml?ref=${BASE}`)),
    ).toBe(true);
  });

  it('filters nothing when the base has no config', () => {
    const { verdicts } = runGate({
      routes: routesFor({ files: ['pnpm-lock.yaml'], config: false }),
    });
    expect(verdicts[0]).toMatchObject({ state: 'failure' });
  });

  it('reads an API answer bigger than 1 MiB, such as a large PR file list with its patches', () => {
    const routes = routesFor({ files: ['pnpm-lock.yaml'] });
    routes[`repos/${REPO}/pulls/7/files`] = [
      { filename: 'pnpm-lock.yaml', patch: 'x'.repeat(2 * 1024 * 1024) },
    ];
    const { code, verdicts } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(code).toBe(0);
    expect(verdicts[0]).toMatchObject({ state: 'success' });
  });

  it('still judges the other PRs a check run names when one of them fails, then fails the job', () => {
    const other = { ...pr({ head: OLDER }), number: 8 };
    const routes = {
      ...routesFor({ reviews: [review(HEAD)] }),
      [`repos/${REPO}/pulls/8`]: other,
      [`repos/${REPO}/pulls/8/reviews`]: [review(OLDER)],
      [`repos/${REPO}/commits/${OLDER}/check-runs`]: { check_runs: [] },
    };
    delete routes[`repos/${REPO}/pulls/7/reviews`];
    const { code, verdicts, judging, stdout } = runGate({
      routes,
      eventName: 'check_run',
      event: {
        action: 'completed',
        check_run: { ...check(), pull_requests: [{ number: 7 }, { number: 8 }] },
      },
    });
    expect(code).toBe(1);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({
      path: `repos/${REPO}/statuses/${OLDER}`,
      state: 'success',
    });
    expect(judging.map((p) => p.path)).toContain(`repos/${REPO}/statuses/${HEAD}`);
    expect(stdout).toContain('PR #7: an API call failed, so its status is left pending');
  });

  it('reads commits only for a Dependabot PR', () => {
    const { calls } = runGate({ routes: routesFor({ reviews: [review(HEAD)] }) });
    expect(calls.some((c) => c.some((a) => a.includes('/commits?')))).toBe(false);
    const dependabot = runGate({
      routes: routesFor({ pull: pr({ author: 'dependabot[bot]', commits: 1 }) }),
    });
    expect(dependabot.verdicts[0]).toMatchObject({ state: 'success' });
  });

  it('judges the PR a CodeRabbit check run names, giving a real pending when it is created', () => {
    const running = {
      ...check({ status: 'in_progress', conclusion: null }),
      started_at: new Date().toISOString(),
    };
    const { verdicts } = runGate({
      routes: routesFor({ runs: [running] }),
      eventName: 'check_run',
      event: { action: 'created', check_run: { ...running, pull_requests: [{ number: 7 }] } },
    });
    expect(verdicts[0]).toMatchObject({ state: 'pending' });
  });

  it('finds the PRs by head commit when a CodeRabbit check run names none', () => {
    const routes = {
      ...routesFor({ runs: [check()] }),
      [`repos/${REPO}/commits/${HEAD}/pulls`]: [
        { number: 7, state: 'open' },
        { number: 8, state: 'closed' },
      ],
    };
    const { verdicts } = runGate({
      routes,
      eventName: 'check_run',
      event: { action: 'completed', check_run: { ...check(), head_sha: HEAD, pull_requests: [] } },
    });
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({ state: 'success' });
  });

  it('stops a dispatch whose number is not written plainly before reading or posting anything', () => {
    const { code, calls } = runGate({
      routes: routesFor(),
      eventName: 'workflow_dispatch',
      event: {},
      env: { PR_NUMBER: '007' },
    });
    expect(code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('judges the PR a dispatch names', () => {
    const { verdicts } = runGate({
      routes: routesFor({ reviews: [review(HEAD)] }),
      eventName: 'workflow_dispatch',
      event: {},
      env: { PR_NUMBER: '7' },
    });
    expect(verdicts[0]).toMatchObject({ state: 'success' });
  });

  it('posts nothing for a fork or a closed PR, and says why', () => {
    const fork = runGate({
      routes: routesFor({ pull: pr({ headRepo: 'someone/fork' }) }),
      yqJson: CONFIG_JSON,
    });
    expect(fork.posts).toEqual([]);
    expect(fork.stdout).toContain('comes from a fork');
    const closed = runGate({ routes: routesFor({ pull: pr({ state: 'closed' }) }) });
    expect(closed.posts).toEqual([]);
    expect(closed.stdout).toContain('no status set');
  });

  it('fails the job when an API call or the status post fails', () => {
    const missing = routesFor();
    delete missing[`repos/${REPO}/pulls/7/reviews`];
    expect(runGate({ routes: missing }).code).toBe(1);
    const refused = {
      ...routesFor({ reviews: [review(HEAD)] }),
      [`POST repos/${REPO}/statuses/${HEAD}`]: 'fail',
    };
    expect(runGate({ routes: refused }).code).toBe(1);
  });

  it('says what it needs when run without the context, and rejects a bad pending limit', () => {
    expect(runGate({ routes: routesFor(), env: { COMMIT_STATUS_CONTEXT: '' } }).code).toBe(2);
    expect(runGate({ routes: routesFor(), env: { AI_REVIEW_PENDING_MINUTES: 'soon' } }).code).toBe(
      2,
    );
  });

  it('runs in a workflow job named apart from the status it posts', () => {
    const workflow = readFileSync(WORKFLOW, 'utf8');
    expect(readFileSync(ACTION, 'utf8')).toContain(`COMMIT_STATUS_CONTEXT: ${CONTEXT}`);
    expect(workflow).toContain('name: Set the AI review status');
    expect(workflow).not.toMatch(/^ +name: AI review$/m);
    expect(workflow).toContain('statuses: write');
    expect(workflow).toContain('types: [opened, edited, synchronize, reopened, ready_for_review]');
    expect(workflow).toContain('types: [created, completed]');
  });
});

describe('the gate script guards against shared heads and races', () => {
  const filtered = () => routesFor({ files: ['pnpm-lock.yaml'] });

  it('puts pending up before any read when the event names the head', () => {
    const { calls, posts, verdicts } = runGate({
      routes: routesFor({ reviews: [review(HEAD)] }),
      event: pullEvent(),
    });
    expect(calls[0]).toContain('POST');
    expect(calls[0]).toContain(`repos/${REPO}/statuses/${HEAD}`);
    expect(posts.map((p) => p.state)).toEqual(['pending', 'success']);
    expect(verdicts).toHaveLength(1);
  });

  it('puts pending up before any read for a CodeRabbit check run that names the PR', () => {
    const listed = {
      number: 7,
      head: { sha: HEAD, repo: { url: `https://api.github.com/repos/${REPO}` } },
    };
    const { calls, verdicts } = runGate({
      routes: routesFor({ runs: [check()] }),
      eventName: 'check_run',
      event: { action: 'completed', check_run: { ...check(), pull_requests: [listed] } },
    });
    expect(calls[0]).toContain('POST');
    expect(verdicts[0]).toMatchObject({ state: 'success' });
  });

  it('posts no pending for a fork', () => {
    const event = pullEvent();
    event.pull_request.head.repo.full_name = 'someone/fork';
    const { posts } = runGate({
      routes: routesFor({ pull: pr({ headRepo: 'someone/fork' }), reviews: [review(HEAD)] }),
      event,
    });
    expect(posts).toEqual([]);
  });

  it('leaves pending when an API call fails after pending went up, where an exemption would have been green', () => {
    const routes = filtered();
    routes[`repos/${REPO}/commits/${HEAD}/pulls`] = 'fail';
    const { code, posts, stdout } = runGate({ routes, yqJson: CONFIG_JSON, event: pullEvent() });
    expect(code).toBe(1);
    expect(posts.map((p) => p.state)).toEqual(['pending']);
    expect(stdout).toContain('so its status is left pending');
  });

  it('refuses the path-filter exemption while another open PR shares the head', () => {
    const routes = filtered();
    routes[`repos/${REPO}/commits/${HEAD}/pulls`] = [
      onHead(7),
      onHead(9),
      onHead(3, HEAD, 'closed'),
      onHead(5, OLDER),
    ];
    const { verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(verdicts[0]).toMatchObject({ state: 'failure' });
    expect(verdicts[0].description).toContain('@coderabbitai review');
    expect(stdout).toContain(
      'every changed file is filtered out, but open PR(s) [9] share this head',
    );
  });

  it('keeps the path-filter exemption when the only other PRs are closed or on another head', () => {
    const routes = filtered();
    routes[`repos/${REPO}/commits/${HEAD}/pulls`] = [
      onHead(7),
      onHead(3, HEAD, 'closed'),
      onHead(5, OLDER),
    ];
    const { verdicts } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(verdicts[0]).toMatchObject({ state: 'success' });
  });

  it('withdraws a path-filter exemption when a peer reaches the head while it is judged', () => {
    const routes = filtered();
    routes[`repos/${REPO}/commits/${HEAD}/pulls`] = {
      __sequence__: [[onHead(7)], [onHead(7), onHead(9)]],
    };
    const { verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(verdicts[0]).toMatchObject({ state: 'failure' });
    expect(stdout).toContain('open PR(s) [9] reached head aaaaaaa while it was judged');
  });

  it('withdraws a Dependabot exemption when a peer reaches the head while it is judged', () => {
    const routes = routesFor({ pull: pr({ author: 'dependabot[bot]', commits: 1 }) });
    routes[`repos/${REPO}/commits/${HEAD}/pulls`] = {
      __sequence__: [[onHead(7)], [onHead(7), onHead(9)]],
    };
    const { verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(verdicts[0]).toMatchObject({ state: 'failure' });
    expect(stdout).toContain('the exemption is withdrawn');
  });

  it('posts over an exemption when a peer reaches the head as it is posted', () => {
    const dependabot = routesFor({ pull: pr({ author: 'dependabot[bot]', commits: 1 }) });
    for (const routes of [filtered(), dependabot]) {
      routes[`repos/${REPO}/commits/${HEAD}/pulls`] = {
        __sequence__: [[onHead(7)], [onHead(7)], [onHead(7), onHead(9)]],
      };
      const { code, verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
      expect(code).toBe(0);
      expect(verdicts.map((p) => [p.path, p.state])).toEqual([
        [`repos/${REPO}/statuses/${HEAD}`, 'success'],
        [`repos/${REPO}/statuses/${HEAD}`, 'failure'],
      ]);
      expect(stdout).toContain('open PR(s) [9] reached head aaaaaaa as its exemption was posted');
    }
  });

  it('refuses the Dependabot exemption while another open PR shares the head', () => {
    const routes = routesFor({ pull: pr({ author: 'dependabot[bot]', commits: 1 }) });
    routes[`repos/${REPO}/commits/${HEAD}/pulls`] = [onHead(7), onHead(12)];
    const { verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(verdicts[0]).toMatchObject({ state: 'failure' });
    expect(stdout).toContain('but open PR(s) [12] share this head commit');
  });

  it('judges a PR again where it moved to when its head or base moved while it was judged', () => {
    for (const moved of [pr({ head: OLDER }), pr({ base: NEW_BASE })]) {
      const routes = {
        ...routesFor({ pull: moved, reviews: [review(moved.head.sha)] }),
        ...Object.fromEntries(
          Object.entries(routesFor({ reviews: [review(moved.head.sha)] })).filter(
            ([k]) => !k.endsWith('/pulls/7') && !k.endsWith('/reviews'),
          ),
        ),
        [`repos/${REPO}/pulls/7`]: { __sequence__: [pr(), moved, moved, moved] },
      };
      const { verdicts, judging, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
      expect(stdout).toContain('moved while it was judged');
      expect(stdout).toContain('attempt 2 of 3');
      expect(verdicts).toHaveLength(1);
      expect(verdicts[0]).toMatchObject({
        path: `repos/${REPO}/statuses/${moved.head.sha}`,
        state: 'success',
      });
      expect(judging.map((p) => p.path)).toContain(`repos/${REPO}/statuses/${HEAD}`);
    }
  });

  it('leaves a PR that keeps moving at pending and says how to judge it again', () => {
    const routes = {
      ...routesFor({ pull: pr({ head: OLDER }) }),
      ...routesFor(),
      [`repos/${REPO}/pulls/7`]: {
        __sequence__: [
          pr(),
          pr({ head: OLDER }),
          pr({ head: OLDER }),
          pr(),
          pr(),
          pr({ head: OLDER }),
        ],
      },
    };
    const { code, verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(code).toBe(0);
    expect(verdicts).toEqual([]);
    expect(stdout).toContain('PR #7 kept moving for 3 attempts, so its head stays pending');
    expect(stdout).toContain('gh workflow run ai-review.yml -f pr=7');
  });

  it('leaves pending on the head a PR moved to on its last attempt', () => {
    const heads = [HEAD, OLDER, 'd'.repeat(40), 'f'.repeat(40)];
    const reads = [pr({ head: heads[0] })];
    for (const head of heads.slice(1, -1)) reads.push(pr({ head }), pr({ head }));
    reads.push(pr({ head: heads.at(-1) }));
    const routes = {
      ...routesFor(),
      ...Object.fromEntries(
        heads.map((h) => [`repos/${REPO}/commits/${h}/check-runs`, { check_runs: [] }]),
      ),
      [`repos/${REPO}/pulls/7`]: { __sequence__: reads },
    };
    const { code, verdicts, judging, stdout } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(code).toBe(0);
    expect(verdicts).toEqual([]);
    expect(judging.map((p) => p.path)).toContain(`repos/${REPO}/statuses/${heads.at(-1)}`);
    expect(stdout).toContain('PR #7 kept moving for 3 attempts');
  });

  it('judges again the open PR still on a head that a stale event marked pending', () => {
    const peer = pr({ number: 12 });
    const routes = {
      ...routesFor({ pull: pr({ head: OLDER }), reviews: [review(OLDER)] }),
      [`repos/${REPO}/commits/${HEAD}/pulls`]: [onHead(12)],
      [`repos/${REPO}/pulls/12`]: peer,
      [`repos/${REPO}/pulls/12/reviews`]: [review(HEAD)],
      [`repos/${REPO}/commits/${HEAD}/check-runs`]: { check_runs: [] },
    };
    const { verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON, event: pullEvent() });
    expect(stdout).toContain('open PR(s) [12] on aaaaaaa are judged again');
    expect(verdicts.map((p) => [p.path, p.state])).toEqual([
      [`repos/${REPO}/statuses/${OLDER}`, 'success'],
      [`repos/${REPO}/statuses/${HEAD}`, 'success'],
    ]);
  });

  it('puts pending on the current head before looking for peers on the head a stale event named', () => {
    const routes = {
      ...routesFor({ pull: pr({ head: OLDER }), reviews: [review(OLDER)] }),
      [`repos/${REPO}/commits/${HEAD}/pulls`]: 'fail',
    };
    const { code, judging, verdicts } = runGate({
      routes,
      yqJson: CONFIG_JSON,
      event: pullEvent(),
    });
    expect(code).toBe(1);
    expect(verdicts).toEqual([]);
    expect(judging.map((p) => p.path)).toEqual([
      `repos/${REPO}/statuses/${HEAD}`,
      `repos/${REPO}/statuses/${OLDER}`,
    ]);
  });

  it("never posts an exemption for a peer judged on another PR's run", () => {
    const routes = {
      ...routesFor({ pull: pr({ head: OLDER }), reviews: [review(OLDER)] }),
      [`repos/${REPO}/commits/${HEAD}/pulls`]: [onHead(12)],
      [`repos/${REPO}/pulls/12`]: pr({ number: 12 }),
      [`repos/${REPO}/pulls/12/reviews`]: [],
      [`repos/${REPO}/pulls/12/files`]: entries('pnpm-lock.yaml'),
      [`repos/${REPO}/commits/${HEAD}/check-runs`]: { check_runs: [] },
    };
    const { verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON, event: pullEvent() });
    expect(verdicts.map((p) => [p.path, p.state])).toEqual([
      [`repos/${REPO}/statuses/${OLDER}`, 'success'],
      [`repos/${REPO}/statuses/${HEAD}`, 'failure'],
    ]);
    expect(stdout).toContain(
      "PR #12 is judged on another PR's run, so its exemption is not posted",
    );
    expect(stdout).toContain('gh workflow run ai-review.yml -f pr=12');
  });

  it("judges the peers on the event's head when the PR leaves it on a later attempt", () => {
    const routes = {
      ...routesFor({ pull: pr({ head: OLDER }), reviews: [review(OLDER)] }),
      [`repos/${REPO}/pulls/7`]: { __sequence__: [pr(), pr({ head: OLDER })] },
      [`repos/${REPO}/commits/${HEAD}/pulls`]: [onHead(7, OLDER), onHead(12)],
      [`repos/${REPO}/pulls/12`]: pr({ number: 12 }),
      [`repos/${REPO}/pulls/12/reviews`]: [review(HEAD)],
      [`repos/${REPO}/commits/${HEAD}/check-runs`]: { check_runs: [] },
    };
    const { verdicts, stdout } = runGate({ routes, yqJson: CONFIG_JSON, event: pullEvent() });
    expect(stdout).toContain('attempt 2 of 3');
    expect(stdout).toContain('open PR(s) [12] on aaaaaaa are judged again');
    expect(verdicts.map((p) => [p.path, p.state])).toEqual([
      [`repos/${REPO}/statuses/${OLDER}`, 'success'],
      [`repos/${REPO}/statuses/${HEAD}`, 'success'],
    ]);
  });

  it('finds a full review after more than a thousand others', () => {
    const chat = Array.from({ length: 100 }, () => review(OLDER));
    const routes = routesFor();
    routes[`repos/${REPO}/pulls/7/reviews`] = {
      __pages__: [...Array.from({ length: 11 }, () => chat), [review(HEAD)]],
    };
    const { verdicts, calls } = runGate({ routes, yqJson: CONFIG_JSON });
    expect(verdicts[0]).toMatchObject({ state: 'success' });
    expect(calls.filter((c) => c.some((a) => a.includes('/reviews?')))).toHaveLength(12);
  });

  it('judges an edited PR against its current base', () => {
    const { calls } = runGate({
      routes: routesFor({ pull: pr({ base: NEW_BASE }) }),
      yqJson: CONFIG_JSON,
      event: pullEvent('edited'),
    });
    expect(
      calls.some((c) => c.includes(`repos/${REPO}/contents/.coderabbit.yaml?ref=${NEW_BASE}`)),
    ).toBe(true);
  });
});

function threadNode(severity, { resolved = false, login = 'coderabbitai' } = {}) {
  return {
    isResolved: resolved,
    comments: {
      nodes: [
        {
          url: 'https://example.test/thread',
          author: { login },
          body: `**<picture></picture> ${severity}** · **Security**\n\n**Do the thing.**`,
          pullRequestReview: { databaseId: 1 },
        },
      ],
    },
  };
}

describe('the gate script applies the policy to what CodeRabbit found', () => {
  const reviewed = (threads) => ({ ...routesFor({ reviews: [review(HEAD)] }), graphql: threads });

  it('turns a finished review red while a finding is open, and green once it is resolved', () => {
    const open = runGate({ routes: reviewed([threadNode('Major')]) });
    expect(open.verdicts.map((p) => p.state)).toEqual(['failure']);
    expect(open.verdicts[0].description).toBe('❌ To deal with: 1 medium (round 1)');
    const done = runGate({ routes: reviewed([threadNode('Major', { resolved: true })]) });
    expect(done.verdicts[0]).toMatchObject({ state: 'success', description: '✅ Nothing left to deal with (round 1)' });
  });

  it('does so when the evidence is a finished check and not a review of the head', () => {
    const routes = { ...routesFor({ runs: [check()], reviews: [review(OLDER)] }), graphql: [threadNode('Major')] };
    expect(runGate({ routes }).verdicts[0]).toMatchObject({ state: 'failure' });
  });

  it('reads every page of threads', () => {
    const settled = Array.from({ length: 150 }, () => threadNode('Minor', { resolved: true }));
    const { verdicts } = runGate({ routes: reviewed([...settled, threadNode('Critical')]) });
    expect(verdicts[0].description).toBe('❌ To deal with: 1 high (round 1)');
  });

  it('never lets a filtered file list outvote an open finding', () => {
    const routes = { ...routesFor({ reviews: [review(HEAD)], files: ['pnpm-lock.yaml'] }), graphql: [threadNode('Major')] };
    expect(runGate({ routes, yqJson: CONFIG_JSON }).verdicts[0]).toMatchObject({ state: 'failure' });
  });

  it('never lets a filtered file list outvote feedback from before the last push', () => {
    const routes = { ...routesFor({ reviews: [review(OLDER)], files: ['pnpm-lock.yaml'] }), graphql: [threadNode('Major')] };
    expect(runGate({ routes, yqJson: CONFIG_JSON }).verdicts[0]).toMatchObject({
      state: 'failure',
      description: '❌ To deal with: 1 medium (round 1)',
    });
  });

  it('stays pending when the threads cannot be read', () => {
    const { code, posts } = runGate({ routes: reviewed('fail'), event: pullEvent() });
    expect(code).toBe(1);
    expect(posts.map((p) => p.state)).toEqual(['pending']);
  });

  it('leaves a dependency update alone, reviewed or not', () => {
    const pull = pr({ author: 'renovate[bot]', commits: 1 });
    const routes = { ...routesFor({ pull, reviews: [review(HEAD)] }), graphql: [threadNode('Major')] };
    routes[`repos/${REPO}/pulls/7/commits`] = [commitBy('renovate[bot]')];
    expect(runGate({ routes }).verdicts[0]).toMatchObject({ state: 'success' });
  });

  it('judges again when someone comments on an open pull request, and ignores issues', () => {
    const comment = (issue) => ({
      routes: reviewed([]),
      eventName: 'issue_comment',
      event: { action: 'created', issue: { number: 7, state: 'open', ...issue }, comment: {} },
    });
    expect(runGate(comment({ pull_request: {} })).verdicts[0]).toMatchObject({ state: 'success' });
    expect(runGate(comment({})).calls).toEqual([]);
  });

  it('writes the findings to the run summary', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'gate-summary-')), 'summary.md');
    runGate({ routes: reviewed([threadNode('Major')]), env: { GITHUB_STEP_SUMMARY: file } });
    expect(readFileSync(file, 'utf8')).toContain('| 👎 to do | medium | 1 | thread |');
  });

  it("uses the central settings' filters when the repository has none, and asks nobody else", () => {
    const routes = {
      ...routesFor({ files: ['pnpm-lock.yaml'], config: false }),
      'repos/owner/coderabbit/contents/.coderabbit.yaml': { content: 'cmV2aWV3czoge30K' },
    };
    expect(runGate({ routes, yqJson: CONFIG_JSON }).verdicts[0]).toMatchObject({ state: 'success' });
  });

  it("adds the central filters only when the repository's own file inherits them", () => {
    const central = { 'repos/owner/coderabbit/contents/.coderabbit.yaml': { content: 'cmV2aWV3czoge30K' } };
    const asked = (yqJson) =>
      runGate({ routes: { ...routesFor(), ...central }, yqJson }).calls.some((c) => c.some((a) => a.includes('owner/coderabbit')));
    expect(asked({ ...CONFIG_JSON, inheritance: true })).toBe(true);
    expect(asked(CONFIG_JSON)).toBe(false);
  });
});
