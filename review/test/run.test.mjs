import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decode, policy } from '../../lib/form.mjs';
import { plainWordsFrom } from '../../lib/judge.mjs';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { run } from '../review.mjs';

vi.hoisted(() => {
  process.env.GH_RETRY_MS = '0';
});
vi.setConfig({ testTimeout: 30_000 });

const REPO = 'owner/repo';
const TOOL = 'd'.repeat(40);
const PNG = '89504e470d0a1a0a0001';
const BODY = '## 📸 Evidence\n\n- badge-shows (screenshot): The lock badge shows on the player';
const restoreEnvironment = rememberEnvironment();

const FAKE_GH = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const world = JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8'));
if (world.offline) {
  console.error('HTTP 502');
  process.exit(1);
}
const input = readFileSync(0, 'utf8');
const path = args.find((arg) => arg.startsWith('repos/') || arg === 'graphql').split('?')[0];
if (input.includes('HEAD:')) {
  if (world.settings === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);
  console.log(JSON.stringify({ data: { repository: { file0: world.settings ? { text: world.settings } : null } } }));
  process.exit(0);
}
if (path.endsWith('/runs') && world.hiccups > 0) {
  world.hiccups--;
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
  console.error('HTTP 403: API rate limit exceeded');
  process.exit(1);
}
if (path.endsWith('/runs') && world.later?.length > 0) {
  Object.assign(world, world.later.shift());
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
}
if (args.includes('DELETE')) {
  const at = world.comments.findIndex(({ id }) => path.endsWith('/issues/comments/' + id));
  if (world.deletesRefused || at < 0) {
    console.error(world.deletesRefused ? 'gh: Forbidden (HTTP 403)' : 'gh: Not Found (HTTP 404)');
    process.exit(1);
  }
  world.comments.splice(at, 1);
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
} else if (path.includes('/comments') && args.includes('POST')) {
  const { body } = JSON.parse(input);
  if (world.commentsRefused) {
    console.error('HTTP 502');
    process.exit(1);
  }
  const at = new Date(Date.now() + 86400000 + (world.commentsPosted = (world.commentsPosted ?? 0) + 1) * 1000).toISOString();
  world.comments.push({ id: 100 + world.commentsPosted, author_association: 'OWNER', created_at: at, updated_at: at, html_url: 'https://example.test/words', body });
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
  console.log('{}');
} else if (args.includes('POST')) {
  const posted = JSON.parse(input);
  const id = world.reviews.length + 1;
  world.reviews.push({ id, author_association: 'OWNER', submitted_at: new Date(Date.now() + world.reviews.length * 3600000).toISOString(), html_url: 'https://example.test/' + id, commit_id: posted.commit_id, body: posted.body });
  if (world.pushedAfterPosting) world.pr.head.sha = world.pushedAfterPosting;
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
  console.log('{}');
} else if (path.endsWith('/zip')) process.stdout.write(Buffer.from(world.zips?.[path.split('/').at(-2)] ?? world.zip, 'base64'));
else if (path.endsWith('/evidence.json') && !world.evidence) {
  console.error('gh: Not Found (HTTP 404)');
  process.exit(1);
} else console.log(JSON.stringify(path === 'graphql' ? { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } }
  : path.endsWith('/reviews') ? world.reviews
  : path.endsWith('/comments') ? world.comments
  : path.endsWith('/commits') ? world.commits ?? []
  : path.endsWith('/artifacts') ? { artifacts: world.artifacts }
  : path.endsWith('/runs') ? { workflow_runs: world.runs }
  : path.endsWith('/jobs') ? { jobs: world.jobs ?? [] }
  : path.endsWith('/pulls/7') ? world.pr
  : path.endsWith('/evidence.json') ? { type: 'file' }
  : path.endsWith('/activity') ? [...(world.toolMovedAt ? [{ after: 'f'.repeat(40), timestamp: world.toolMovedAt }] : []), { after: world.tool, timestamp: '2026-12-01T00:00:00Z' }]
  : []));
`;

const FAKE_CLAUDE = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } = require('node:fs');
const prompt = readFileSync(0, 'utf8');
const seen = (name) => (existsSync(name) ? readFileSync(name).toString('hex') : null);
const claims = existsSync('claims.md') ? readFileSync('claims.md', 'utf8') : null;
const change = existsSync('change.diff');
appendFileSync(process.env.FAKE_ASKED, JSON.stringify({ args: process.argv.slice(2), prompt, change, files: existsSync('code') && readdirSync('code').filter((name) => name !== '.git'), claims, picture: seen('evidence/test-0-10/badge-shows.png') ?? seen('evidence/test-0-11/badge-shows.png'), request: existsSync('request.md') && readFileSync('request.md', 'utf8'), again: existsSync('request.md') && readFileSync('request.md', 'utf8').includes('Another look at the same commit') }) + '\\n');
const world = JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8'));
const { proven, looks = [], reviews } = world;
if (world.slow > 0) {
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify({ ...world, slow: world.slow - 1 }));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000);
}
if (prompt.startsWith('# Tell people')) {
  const now = world.words?.shift() ?? {};
  if (now.meanwhile) Object.assign(world, now.meanwhile);
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
  const form = { title: 'A badge you can see', what: 'A small badge that shows on the player.', before: 'There was no badge.', now: 'There is a badge.', why: 'So that you know.', when: 'With the next update.', category: 'feature', impact: 'minor', noticeable: true, steps: ['Open the player.'], tryThis: 'Look at the top left.', ...now.form };
  console.log(JSON.stringify(now.fails ? { is_error: true, result: 'Out of usage' } : { is_error: false, structured_output: form }));
  process.exit(0);
}
const wanted = existsSync('request.md') ? readFileSync('request.md', 'utf8') : '';
if (prompt.startsWith('# Look for things that are built twice')) {
  const { twice = [] } = world;
  const findings = twice === 'fails' ? [] : twice.map((one) => ({ severity: 'major', file: 'b.mjs', line: 2, existing: { file: 'a.txt', line: 1 }, title: 'The counting exists twice', why: 'A fix would be forgotten in one of them.', fix: 'Share it.', ...one }));
  console.log(JSON.stringify(twice === 'fails' ? { is_error: true, result: 'Out of usage' } : { is_error: false, structured_output: { findings } }));
  process.exit(0);
}
const found = looks[reviews.length] ?? [];
if (found === 'fails') {
  console.log(JSON.stringify({ is_error: true, result: 'Out of usage' }));
  process.exit(0);
}
if (found === 'a push meanwhile') {
  world.pr.head.sha = 'b'.repeat(40);
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
}
if (found === 'GitHub is gone') writeFileSync(process.env.FAKE_WORLD, JSON.stringify({ ...world, offline: true }));
const findings = (Array.isArray(found) ? found : []).map((severity) => ({ severity, file: 'a.txt', line: 1, title: 'A ' + severity + ' fault', why: 'Given an empty list it divides by zero.', fix: 'Return early.' }));
const earlier = [...wanted.matchAll(/^### (r\\d+#\\d+) /gm)].map(([, id]) => ({ id, settled: false, why: 'It is still there.' }));
const form = prompt.startsWith('# Judge the evidence')
  ? { claims: [...claims.matchAll(/^## (\\S+) \\(/gm)].map(([, id]) => ({ id, proven: proven === true || (Array.isArray(proven) && proven.includes(id)), why: 'The picture shows what it shows.' })) }
  : { summary: 'The change is sound.', findings, earlier };
console.log(JSON.stringify({ is_error: false, structured_output: form }));
`;

let folder;
let world;
let said;

function save(over) {
  world = { ...JSON.parse(readFileSync(process.env.FAKE_WORLD, { encoding: 'utf8', flag: 'a+' }) || '{}'), ...over };
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
}

const reviews = () => JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8')).reviews;
const everyAsked = () => (existsSync(process.env.FAKE_ASKED) ? readFileSync(process.env.FAKE_ASKED, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
const isForWords = ({ prompt }) => prompt.startsWith('# Tell people');
const isForTwice = ({ prompt }) => prompt.startsWith('# Look for things that are built twice');
const asked = () => everyAsked().filter((one) => !isForWords(one) && !isForTwice(one));
const askedForTwice = () => everyAsked().filter(isForTwice);
const askedForWords = () => everyAsked().filter(isForWords);
const comments = () => JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8')).comments;

async function reviewPrWith(options, ...args) {
  said = [];
  await run(['7', '--repo', REPO, '--with', 'claude', ...args], TOOL, { newest: () => ({ commit: TOOL }), everyMs: 5, ...options });
  return said.join('\n');
}

const reviewPr = (...args) => reviewPrWith({}, ...args);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'run-'));
  const repo = join(folder, 'repo');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('commit', '--quiet', '--allow-empty', '-m', 'base');
  git('switch', '--quiet', '-c', 'work');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'a');
  git('update-ref', 'refs/pull/7/head', 'HEAD');
  const sha = git('rev-parse', 'HEAD');
  git('switch', '--quiet', 'main');
  for (const [name, text] of [['gh', FAKE_GH], ['claude', FAKE_CLAUDE]]) {
    writeFileSync(join(folder, name), text);
    chmodSync(join(folder, name), 0o755);
  }
  Object.assign(process.env, { PATH: `${folder}:${process.env.PATH}`, FAKE_REPO: repo, FAKE_WORLD: join(folder, 'world.json'), FAKE_ASKED: join(folder, 'asked'), XDG_CACHE_HOME: join(folder, 'cache'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`, GIT_CONFIG_VALUE_0: `https://github.com/${REPO}.git` });
  const home = { full_name: REPO };
  save({
    evidence: true,
    tool: TOOL,
    proven: true,
    reviews: [],
    comments: [],
    pr: { number: 7, title: 'feat: a badge', body: BODY, state: 'open', commits: 1, author_association: 'OWNER', user: { login: 'someone' }, base: { ref: 'main' }, head: { sha, repo: home } },
    runs: [{ id: 1, name: 'CI', workflow_id: 1, path: '.github/workflows/ci.yml', head_sha: sha, status: 'completed', conclusion: 'success', html_url: 'https://example.test/runs/1', repository: home, head_repository: home }],
    artifacts: [{ id: 10, name: 'evidence-test-0-1-0a1b2c3d', size_in_bytes: 100, expired: false, created_at: '2026-12-23T10:00:00Z' }],
    zip: storedZip('badge-shows.png'),
  });
  vi.spyOn(console, 'log').mockImplementation((line) => said.push(line));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnvironment();
});

function storedZip(...names) {
  const content = Buffer.from(PNG, 'hex');
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const name of names) {
    const title = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt16LE(title.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(content.length, 20);
    central.writeUInt16LE(title.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, title, content);
    centrals.push(central, title);
    offset += local.length + title.length + content.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]).toString('base64');
}

describe('a merge of the base branch', () => {
  function takeInMain(byHand) {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: process.env.FAKE_REPO, encoding: 'utf8' }).trim();
    const first = world.pr.head.sha;
    writeFileSync(join(process.env.FAKE_REPO, 'theirs.txt'), 'theirs\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'theirs');
    const second = git('rev-parse', 'HEAD');
    git('switch', '--quiet', 'work');
    git('merge', '--quiet', '--no-ff', '--no-commit', 'main');
    if (byHand) writeFileSync(join(process.env.FAKE_REPO, 'a.txt'), byHand);
    git('add', '.');
    git('commit', '--quiet', '--no-edit');
    const sha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/pull/7/head', sha);
    git('switch', '--quiet', 'main');
    save({ pr: { ...world.pr, head: { ...world.pr.head, sha } }, commits: [{ sha, parents: [{ sha: first }, { sha: second }] }], runs: world.runs.map((run) => ({ ...run, id: 2, head_sha: sha })), artifacts: world.artifacts.map((artifact) => ({ ...artifact, id: 11 })) });
    return { first, sha };
  }

  it('needs no new look, no new judgement of the claims and no new ending', async () => {
    await reviewPr('--wait');
    const before = [everyAsked().length, comments().length, reviews().length];
    const { first } = takeInMain();
    expect(await reviewPr('--wait')).toContain(`✅ Nothing left to deal with (round 1, 1 claim proven, carried over from ${first.slice(0, 7)})`);
    expect([everyAsked().length, comments().length, reviews().length]).toEqual(before);
  });

  it('gets the claims judged on the new commit that were not judged before', async () => {
    await reviewPr();
    const { first, sha } = takeInMain();
    expect(await reviewPr('--wait')).toContain('1 claim proven, carried over from');
    expect(comments().at(-1).body).toContain(`about ${sha.slice(0, 7)}, after the review of ${first.slice(0, 7)}, since which only the base branch was merged in. It is not a review.`);
    expect(asked()).toHaveLength(2);
    expect(asked()[1].picture).toBe(PNG);
    expect(reviews().at(-1).commit_id).toBe(sha);
  });

  it('is looked at when somebody asks for it, as a change and not as the same commit', async () => {
    await reviewPr('--wait');
    takeInMain();
    const { sha } = world.pr.head;
    expect(await reviewPr('--again')).toContain(`1 claim not judged for ${sha.slice(0, 7)} yet`);
    expect(asked().at(-1)).toMatchObject({ change: true, again: false });
    expect(asked()).toHaveLength(3);
  });

  it('is reviewed when code was changed by hand in it', async () => {
    await reviewPr('--wait');
    takeInMain('slipped in\n');
    await reviewPr();
    expect(asked()).toHaveLength(3);
    expect(asked().at(-1).request).toContain('# Round 2');
  });
});

describe('review-pr does whatever is next', () => {
  it('reviews the code, then judges the claims with their files, then has nothing left to do', async () => {
    expect(await reviewPr()).toContain('1 claim not judged');
    expect(asked()).toMatchObject([{ claims: expect.stringContaining('badge-shows (screenshot)'), picture: null, request: expect.stringContaining('# Round 1') }]);
    expect(await reviewPr()).toContain('✅ Nothing left to deal with (round 1, 1 claim proven)');
    expect(asked()[1]).toMatchObject({ claims: expect.stringContaining('evidence/test-0-10/badge-shows.png'), picture: PNG, request: false });
    expect(reviews().at(-1).body).toMatch(/## 📸 Evidence: [\s\S]*✅[\s\S]*\[badge-shows\.png from test-0\]\(https:\/\/example\.test\/runs\/1\)/);
    expect(await reviewPr()).toContain('✅');
    expect(asked()).toHaveLength(2);
  });

  it('is told apart from today only by the switch', async () => {
    save({ evidence: false });
    expect(await reviewPr()).toContain('✅ Nothing left to deal with (round 1)');
    expect(asked()).toMatchObject([{ claims: null }]);
    expect(await reviewPr()).toContain('✅');
    expect(asked()).toHaveLength(1);
  });

  it('spends no review on a description without claims', async () => {
    save({ pr: { ...world.pr, body: 'It works.' } });
    await expect(reviewPr()).rejects.toThrow('## 📸 Evidence');
    expect(asked()).toHaveLength(0);
  });

  it('does not wait for CI, and says which claim has no file', async () => {
    await reviewPr();
    save({ runs: [{ ...world.runs[0], status: 'in_progress', conclusion: null }] });
    expect(await reviewPr()).toMatch(/still running.*CI.*Run review-pr 7 again/);
    save({ runs: world.runs.map((one) => ({ ...one, status: 'completed', conclusion: 'success' })), artifacts: [] });
    expect(await reviewPr()).toMatch(/nothing for badge-shows.*badge-shows\.png or badge-shows\.jpg/);
    save({ runs: [] });
    expect(await reviewPr()).toContain('CI has not run');
    expect(asked()).toHaveLength(1);
  });

  it('waits for every job, because one that is still going may say the opposite', async () => {
    await reviewPr();
    save({ runs: [...world.runs, { ...world.runs[0], id: 2, name: 'Device tests', status: 'in_progress', conclusion: null }] });
    expect(await reviewPr()).toMatch(/still running.*Device tests/);
    expect(asked()).toHaveLength(1);
  });

  it('shows the judge the file of every job and which job that is, and records them all', async () => {
    save({ artifacts: [...world.artifacts, { ...world.artifacts[0], id: 11, name: 'evidence-device-0-1-0a1b2c3d' }] });
    await reviewPr();
    await reviewPr();
    const { claims } = asked()[1];
    expect(claims).toContain('- evidence/test-0-10/badge-shows.png (job test-0 of the workflow CI)');
    expect(claims).toContain('- evidence/device-0-11/badge-shows.png (job device-0 of the workflow CI)');
    expect(decode(reviews().at(-1).body, 'evidence').artifacts).toEqual([10, 11]);
  });

  it('judges nothing when it cannot read all that CI made', async () => {
    await reviewPr();
    save({ artifacts: [...world.artifacts, { ...world.artifacts[0], id: 11, name: 'evidence-other-0-1-0a1b2c3d', expired: true }] });
    expect(await reviewPr()).toMatch(/expired/);
    expect(asked()).toHaveLength(1);
  });

  it('judges a claim that was not proven again only when CI has made a new file', async () => {
    save({ proven: false });
    await reviewPr();
    expect(await reviewPr()).toMatch(/1 claim not proven[\s\S]*badge-shows/);
    save({ proven: true });
    expect(await reviewPr()).toContain('1 claim not proven');
    expect(asked()).toHaveLength(2);
    save({ artifacts: [...world.artifacts, { ...world.artifacts[0], id: 11, name: 'evidence-test-0-2-0a1b2c3d' }] });
    expect(await reviewPr()).toContain('✅');
    expect(asked()).toHaveLength(3);
  });

  describe('with two claims', () => {
    const TWO = `${BODY}\n- stays-locked (screenshot): Swiping does nothing`;
    const again = (job = 'test') => [...world.artifacts, { ...world.artifacts[0], id: 11, name: `evidence-${job}-0-2-0a1b2c3d` }];
    beforeEach(() => save({ zip: storedZip('badge-shows.png', 'stays-locked.png'), pr: { ...world.pr, body: TWO } }));

    it('judges only the one whose words changed, and says how many were proven before', async () => {
      save({ proven: ['badge-shows'] });
      await reviewPr();
      expect(await reviewPr()).toContain('1 claim not proven');
      save({ proven: true, pr: { ...world.pr, body: TWO.replace('Swiping', 'Swiping up') } });
      await reviewPr();
      expect(asked().at(-1).prompt).toMatch(/^# Look at the claims[\s\S]*Never ask for more than the risk deserves/);
      expect(asked().at(-1).request).toMatch(/- stays-locked \(screenshot\): Swiping does nothing\n  - Gone, or in other words now\. It was judged NOT proven[\s\S]*## The claims now[\s\S]*Swiping up does nothing\n  - New/);
      expect(asked().at(-1).request).not.toContain('Another look at the same commit');
      expect(reviews().at(-1).body).toContain('Round 2: Opus 5.6 (medium) looked only at the claims of');
      expect(await reviewPr()).toContain('2 claims proven');
      expect(asked().at(-1).claims).toMatch(/## stays-locked \(/);
      expect(asked().at(-1).claims).not.toContain('badge-shows');
      expect(reviews().at(-1).body).toMatch(/✅ Proven before, for this same commit, and not judged again: 1 in \[round 1\]\(https:\/\/example\.test\/2\)/);
      expect(decode(reviews().at(-1).body, 'evidence').claims).toBe('stays-locked (screenshot): Swiping up does nothing');
    }, 30_000);

    it('reviews the code again after a push or with --again, also when the claims changed', async () => {
      await reviewPr();
      save({ pr: { ...world.pr, body: BODY } });
      await reviewPr('--again');
      expect(asked().at(-1).prompt).toMatch(/^# Review one pull request/);
      expect(asked().at(-1).request).not.toContain('Only the claims changed');
      expect(decode(reviews().at(-1).body)).not.toHaveProperty('only');
    }, 30_000);

    it('judges a proven one again when its job ran again, so that a pass can become a failure', async () => {
      await reviewPr();
      expect(await reviewPr()).toContain('✅ Nothing left');
      expect(await reviewPr()).toContain('judged already');
      expect(asked()).toHaveLength(2);
      save({ artifacts: again(), proven: ['badge-shows'] });
      expect(await reviewPr()).toMatch(/1 claim not proven[\s\S]*claim stays-locked/);
      expect(asked()).toHaveLength(3);
    }, 30_000);

    it('takes the proof away when its job ran again and made no file for it, and still judges the other one', async () => {
      await reviewPr();
      expect(await reviewPr()).toContain('2 claims proven');
      save({ artifacts: again(), zips: { 11: storedZip('badge-shows.png') } });
      await expect(reviewPr()).rejects.toThrow('no usable review');
      expect(asked().at(-1).prompt).toContain('stays-locked has no file, so it is not proven');
      save({ proven: [] });
      expect(await reviewPr()).toContain('2 claims not proven');
      expect(asked().at(-1).claims).toMatch(/## badge-shows [\s\S]*badge-shows\.png[\s\S]*## stays-locked [\s\S]*None: its job ran again/);
      const before = asked().length;
      expect(await reviewPr()).toContain('judged already');
      expect(asked()).toHaveLength(before);
    }, 30_000);

    it('keeps what is proven when a run was cancelled, because no newer file took its place', async () => {
      await reviewPr();
      await reviewPr();
      save({ runs: [{ ...world.runs[0], conclusion: 'cancelled' }] });
      const told = await reviewPr();
      expect(told).toContain('2 claims proven');
      expect(told).toContain('judged already');
      expect(asked()).toHaveLength(2);
    }, 30_000);

    it('names the claim that has no file, also when it judges another one again', async () => {
      await reviewPr();
      await reviewPr();
      save({ artifacts: again(), pr: { ...world.pr, body: `${BODY}\n- not-there (screenshot): It is there` } });
      expect(await reviewPr('--wait')).toMatch(/1 claim not judged[\s\S]*🛑 It stopped: [^\n]*nothing for not-there/);
      expect(asked()).toHaveLength(4);
      expect(asked().at(-1).claims).not.toContain('not-there');
      save({ artifacts: [...again(), { ...world.artifacts[0], id: 12, name: 'evidence-test-0-3-0a1b2c3d' }] });
      expect(await reviewPr()).toMatch(/1 claim not judged[\s\S]*nothing for not-there/);
      expect(asked()).toHaveLength(5);
    }, 30_000);

    it('judges only what the job that ran again had made, also when another job still has a file for it', async () => {
      const [first] = world.artifacts;
      const device = (id, attempt) => ({ ...first, id, name: `evidence-device-0-${String(attempt)}-0a1b2c3d` });
      save({ artifacts: [first, device(11, 1)], zips: { 11: storedZip('stays-locked.png') } });
      await reviewPr();
      expect(await reviewPr()).toContain('2 claims proven');
      save({ artifacts: [first, device(11, 1), device(12, 2)], zips: { 11: storedZip('stays-locked.png'), 12: storedZip('other.png') } });
      expect(await reviewPr()).toContain('2 claims proven');
      expect(asked()).toHaveLength(3);
      expect(asked().at(-1).claims).toContain('stays-locked');
      expect(asked().at(-1).claims).not.toContain('badge-shows');
      expect(await reviewPr()).toContain('judged already');
      expect(asked()).toHaveLength(3);
    }, 30_000);
  });

  it('says that a newer file could be missed when every claim is proven and a file is gone', async () => {
    await reviewPr();
    await reviewPr();
    save({ artifacts: [{ ...world.artifacts[0], expired: true }] });
    expect(await reviewPr()).toMatch(/✅ Nothing left[\s\S]*⚠️ Every claim is proven, but/);
    expect(asked()).toHaveLength(2);
  });

  it('posts nothing in a dry run', async () => {
    expect(await reviewPr('--dry-run')).toContain('Round 1');
    expect(reviews()).toEqual([]);
  });

  it('tells beside the review that the settings could not be read, and reviews as ever', async () => {
    save({ settings: `uses: ${policy.tool.repo}/.github/workflows/ai-review.yml@main` });
    expect(await reviewPr()).not.toContain('settings');
    expect(console.error.mock.calls.flat().join('\n')).toContain(`❓ ${REPO}: could not check its settings`);
    expect(reviews()).toHaveLength(1);
    expect(reviews()[0].body).not.toContain('settings');
  });

  it('does not wait for settings that take too long', async () => {
    save({ settings: 'slow' });
    expect(await reviewPr()).toContain('1 claim not judged');
    expect(console.error.mock.calls.flat().join('\n')).toContain('could not check its settings in time');
    expect(reviews()).toHaveLength(1);
  }, 20_000);

  it('names the version of the tool in the form, and reviews again when that one was old', async () => {
    await reviewPr();
    expect(decode(reviews()[0].body).tool).toBe(TOOL);
    save({ tool: 'e'.repeat(40) });
    await reviewPr();
    expect(asked()).toHaveLength(2);
    expect(reviews()).toHaveLength(2);
  });

  it('runs a changed copy of itself only as a dry run', async () => {
    const args = ['7', '--repo', REPO, '--with', 'claude'];
    await expect(run(args, null)).rejects.toThrow('--dry-run');
    expect(asked()).toHaveLength(0);
    await run([...args, '--dry-run'], null);
    expect(asked()).toHaveLength(1);
    expect(reviews()).toEqual([]);
  });
});

describe('a reviewer that is too slow', () => {
  beforeEach(() => {
    process.env.REVIEW_LIMIT_MS = '3000';
    save({ evidence: false });
  });

  it('is asked once more, with as much time again, and that is said', async () => {
    save({ slow: 1 });
    expect(await reviewPr()).toContain('✅');
    expect(asked()).toHaveLength(2);
    expect(reviews()).toHaveLength(1);
    expect(console.error.mock.calls.flat().join('\n')).toMatch(/attempt 1 was not done after 3s: claude took too long and was stopped\. So it is tried once more/);
  }, 30_000);

  it('is not asked for ever', async () => {
    save({ slow: 9 });
    await expect(reviewPr()).rejects.toThrow('no usable review');
    expect(asked()).toHaveLength(2);
    expect(reviews()).toEqual([]);
  }, 30_000);
});

describe('the first review looks until it finds nothing serious', () => {
  const looksOf = (...looks) => save({ evidence: false, looks });

  it('looks again after each serious finding, posts every look, and stops at one that brings only minor ones', async () => {
    looksOf(['major'], ['critical', 'minor'], ['minor'], ['major']);
    const told = await reviewPr();
    expect(asked().map(({ again }) => again)).toEqual([false, true, true]);
    expect(reviews()).toHaveLength(3);
    expect(told).toContain('❌ To deal with: 1 high, 1 medium, 1 low (round 3)');
    expect(told).toMatch(/r1#1[\s\S]*r2#1[\s\S]*r2#2/);
    expect(told).not.toMatch(/r3#1|⚠️/);
    await reviewPr();
    expect(asked()).toHaveLength(3);
  }, 30_000);

  it('looks once when the first look brings nothing serious', async () => {
    looksOf(['minor'], ['major']);
    expect(await reviewPr()).toContain('1 low (round 1)');
    expect(asked()).toHaveLength(1);
  });

  it('ends at the limit, and says that there may be more', async () => {
    const { maxLooks } = policy.firstReview;
    looksOf(...Array(maxLooks + 2).fill(['major']));
    expect(await reviewPr()).toContain(`stopped after ${String(maxLooks)} looks`);
    await reviewPr();
    expect(reviews()).toHaveLength(maxLooks);
  }, 30_000);

  it('keeps what it found when a later look fails, and goes on from there the next time', async () => {
    looksOf(['major'], 'fails');
    const told = await reviewPr();
    expect(told).toContain('r1#1');
    expect(told).toContain('The first review is not finished');
    expect(reviews()).toHaveLength(1);
    looksOf(['major'], ['minor']);
    expect(await reviewPr()).not.toContain('not finished');
    expect(reviews()).toHaveLength(2);
    expect(asked().at(-1).again).toBe(true);
  }, 30_000);

  it('stops when the tool moved on, because its looks do not count any more', async () => {
    looksOf(...Array(9).fill(['major']));
    save({ toolMovedAt: new Date(Date.now() + 30 * 60_000).toISOString() });
    const told = await reviewPr();
    expect(told).toContain('The first review is not finished: review-pr itself has a newer version');
    expect(told).toContain('again and it goes on');
    expect(asked()).toHaveLength(2);
  }, 30_000);

  it('does not promise to go on when a push ended it', async () => {
    looksOf(['major'], 'a push meanwhile');
    const told = await reviewPr();
    expect(told).toContain('No review of bbbbbbb yet');
    expect(told).toMatch(/The first review ended early: a new commit was pushed/);
    expect(told).not.toContain('it goes on');
    expect(reviews()).toHaveLength(1);
  }, 30_000);

  it('still shows what it found when GitHub cannot be reached any more', async () => {
    looksOf(['major'], 'GitHub is gone');
    const told = await reviewPr();
    expect(told).toContain('r1#1');
    expect(told).toContain('The first review is not finished');
  }, 30_000);

  it('looks once in a dry run', async () => {
    looksOf(['major'], ['major']);
    await reviewPr('--dry-run');
    expect(asked()).toHaveLength(1);
    expect(reviews()).toEqual([]);
  });
});

describe('the look for things that are built twice', () => {
  beforeEach(() => {
    const cwd = process.env.FAKE_REPO;
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }).trim();
    git('switch', '--quiet', 'work');
    writeFileSync(join(cwd, 'b.mjs'), Array.from({ length: policy.twice.fromAddedLines }, (_, index) => `count(${String(index)});\n`).join(''));
    git('add', '.');
    git('commit', '--quiet', '-m', 'b');
    git('update-ref', 'refs/pull/7/head', 'HEAD');
    const sha = git('rev-parse', 'HEAD');
    git('switch', '--quiet', 'main');
    save({ evidence: false, pr: { ...world.pr, head: { ...world.pr.head, sha } }, runs: world.runs.map((one) => ({ ...one, head_sha: sha })) });
  });

  it('is made beside the first look only, and its findings are in the same round', async () => {
    save({ looks: [['minor'], ['minor']], twice: [{}] });
    const told = await reviewPr();
    expect(told).toMatch(/r1#1 \(medium\) b\.mjs:2: ♻️ The counting exists twice[\s\S]*`a\.txt:1`[\s\S]*r1#2 \(low\)/);
    expect(asked()).toHaveLength(2);
    expect(askedForTwice()).toHaveLength(1);
    expect(reviews()[0].body).toContain('A separate search for things that are built twice was done too.');
    await reviewPr('--again');
    expect(askedForTwice()).toHaveLength(1);
  }, 30_000);

  it('says that it found nothing', async () => {
    expect(await reviewPr()).toContain('✅ Nothing left');
    expect(reviews()[0].body).toContain('A separate search for things that are built twice found nothing more.');
  }, 30_000);

  it('does not say that nothing is built twice when the other look may have found that', async () => {
    save({ looks: [['minor']], twice: [] });
    expect(await reviewPr()).toContain('r1#1 (low)');
    expect(reviews()[0].body).toContain('found nothing more.');
    expect(reviews()[0].body).not.toMatch(/nothing[^.]* is built twice/i);
  }, 30_000);

  it('never stops the review when it fails or names a place that is not there', async () => {
    for (const twice of ['fails', [{ existing: { file: 'nowhere.mjs', line: 1 } }]]) {
      save({ twice, reviews: [], comments: [] });
      expect(await reviewPr()).toContain('✅ Nothing left');
      expect(reviews()[0].body).toContain('The look for things that are built twice failed');
    }
    expect(askedForTwice().at(-1).prompt).toContain('form.findings[0].existing.file: there is no nowhere.mjs under code/');
  }, 30_000);

  it('ends with the review when that one fails', async () => {
    save({ looks: ['fails'], twice: [{}] });
    await expect(reviewPr()).rejects.toThrow('no usable review');
    expect(reviews()).toEqual([]);
  }, 30_000);

  it('is left out when the change adds little code', async () => {
    const sha = execFileSync('git', ['rev-parse', 'work~1'], { cwd: process.env.FAKE_REPO, encoding: 'utf8' }).trim();
    save({ pr: { ...world.pr, head: { ...world.pr.head, sha } } });
    expect(await reviewPr()).toContain('✅ Nothing left');
    expect(askedForTwice()).toHaveLength(0);
  }, 30_000);
});

describe('the ending in plain words', () => {
  const NONE = 'has no ending in plain words yet';
  beforeEach(() => save({ evidence: false }));

  it('is written once nothing blocks, posted as one comment, and then nothing is left to do', async () => {
    expect(await reviewPr()).toContain('✅ Nothing left to deal with (round 1)');
    expect(askedForWords()).toMatchObject([{ change: false, claims: null, request: false, prompt: expect.stringMatching(/<material name="request">\n# feat: a badge[\s\S]*<material name="change">[\s\S]*\+a\n/) }]);
    expect(askedForWords()[0].prompt).not.toMatch(/<material name="(?:claims|project)">/);
    expect(comments()).toHaveLength(1);
    const { body } = comments()[0];
    expect(body).toMatch(/^## 🎉 In plain words: A badge you can see\n\n\*\*🆕 Feature · Minor\*\*\n\n[\s\S]*⏮️ \*\*Before:\*\* There was no badge\.[\s\S]*1\. Open the player\.[\s\S]*🧪 \*\*Try this:\*\*/);
    expect(plainWordsFrom(comments(), 7)).toMatchObject({ title: 'A badge you can see', category: 'feature', impact: 'minor', noticeable: true, commit: world.pr.head.sha });
    expect(reviews()).toHaveLength(1);
    expect(await reviewPr()).toContain('✅');
    expect(everyAsked()).toHaveLength(2);
  }, 30_000);

  it('is not written while something blocks, and is the only thing left to do after an answer', async () => {
    save({ looks: [['minor']] });
    expect(await reviewPr()).toContain('1 low');
    expect(everyAsked()).toHaveLength(1);
    save({ comments: [{ id: 5, author_association: 'OWNER', updated_at: new Date(Date.now() + 1000).toISOString(), html_url: '', body: 'r1#1: not doing this, it is on purpose' }] });
    expect(await reviewPr()).toContain('✅');
    expect(asked()).toHaveLength(1);
    expect(comments()).toHaveLength(2);
    expect(comments()[0].body).toContain('r1#1');
  }, 30_000);

  it('is told the claims and how each was judged', async () => {
    save({ evidence: true });
    expect(await reviewPr()).toContain('1 claim not judged');
    expect(askedForWords()).toHaveLength(0);
    expect(await reviewPr()).toContain('✅');
    expect(askedForWords()[0].prompt).toMatch(/<material name="claims">\n- badge-shows \(screenshot\): The lock badge shows on the player\n  - Proven: The picture shows/);
  }, 30_000);

  it('is the last comment again when it is written anew, and only its own older one is taken away', async () => {
    await reviewPr();
    const [first] = comments();
    const person = (id, body) => ({ ...first, id, body });
    const others = [person(1, 'Nice.'), person(2, `Look at this:\n${first.body}`), person(3, first.body.replace(/<!-- ai-plain[^>]*>/, ''))];
    save({ comments: [first, ...others], words: [{ form: { title: 'Better words' } }] });
    expect(await reviewPr('--explain')).toContain('✅');
    expect(comments().slice(0, -1)).toEqual(others);
    expect(comments().at(-1).body).toContain('Better words');
  }, 30_000);

  it('is there and counts when the older one cannot be taken away, and says so', async () => {
    await reviewPr();
    save({ deletesRefused: true, words: [{ form: { title: 'Better words' } }] });
    expect(await reviewPr('--explain')).toContain('✅');
    expect(console.error.mock.calls.flat().join('\n')).toContain('the new ending is there, but the one from before, comment 101, could not be taken away');
    expect(plainWordsFrom(comments(), 7).title).toBe('Better words');
    save({ deletesRefused: false, words: [{ form: { title: 'The best words' } }] });
    await reviewPr('--explain');
    expect(comments()).toMatchObject([{ body: expect.stringContaining('The best words') }]);
  }, 30_000);

  it('keeps the older one when the new one cannot be posted', async () => {
    await reviewPr();
    const before = comments();
    save({ commentsRefused: true });
    await expect(reviewPr('--explain')).rejects.toThrow('The one from before stays and still counts');
    expect(comments()).toEqual(before);
  }, 30_000);

  it('is written in one go, with less effort than the review and without tools or files', async () => {
    await reviewPr();
    const option = ({ args }, name) => args[args.indexOf(name) + 1];
    expect(option(asked()[0], '--effort')).toBe(policy.reviewers.claude.effort);
    expect(option(asked()[0], '--tools')).toContain('Read');
    expect(option(askedForWords()[0], '--effort')).toBe(policy.words.effort.claude);
    expect(option(askedForWords()[0], '--tools')).toBe('');
    expect(comments()[0].body).toContain('It is not a review.');
  }, 30_000);

  it('may put only what the project says between quotes, and is told what was wrong', async () => {
    save({ words: [{ form: { steps: ['Tap “Player settings”.'] } }] });
    expect(await reviewPr()).toContain('✅');
    expect(askedForWords()[1].prompt).toContain('form.steps[0] has “Player settings” between quotes, and no text of the project says that letter for letter');
    save({ words: Array(2).fill({ form: { steps: ['Tap “Player settings”.'] } }) });
    await expect(reviewPr('--explain')).rejects.toThrow('no usable review');
    expect(comments()).toHaveLength(1);
  }, 30_000);

  it('is posted when the older one is deleted while it is written', async () => {
    await reviewPr();
    save({ comments: comments(), words: [{ meanwhile: { comments: [] } }] });
    expect(await reviewPr('--explain')).toContain('✅');
    expect(comments()).toHaveLength(1);
  }, 30_000);

  it('can be written again on request, and only when nothing else comes first', async () => {
    await expect(reviewPr('--explain')).rejects.toThrow('First this: ❌ No review of');
    await reviewPr();
    save({ words: [{ form: { title: 'Better words' } }] });
    expect(await reviewPr('--explain')).toContain('✅');
    expect(comments()).toHaveLength(1);
    expect(comments()[0].body).toContain('Better words');
    expect(asked()).toHaveLength(1);
    save({ words: [{ fails: true }, { fails: true }] });
    await expect(reviewPr('--explain')).rejects.toThrow('The one from before stays and still counts. To try again: review-pr 7 --explain');
    expect(comments()[0].body).toContain('Better words');
    await expect(reviewPr('--explain', '--wait')).rejects.toThrow('usage');
    await expect(reviewPr('--explain', '--again')).rejects.toThrow('usage');
  }, 30_000);

  it('keeps the review when it fails twice, says so, and the next run does only this', async () => {
    save({ words: [{ fails: true }, { fails: true }] });
    await expect(reviewPr()).rejects.toThrow('the ending in plain words was not written: no usable review');
    expect(said.join('\n')).toContain(NONE);
    expect(reviews()).toHaveLength(1);
    expect(comments()).toEqual([]);
    expect(await reviewPr()).toContain('✅');
    expect(asked()).toHaveLength(1);
    expect(askedForWords()).toHaveLength(3);
  }, 30_000);

  it('says what was refused, asks once more, and then shows the text and posts nothing', async () => {
    save({ words: [{ form: { now: 'Open http://192.168.1.5 to see it.' } }] });
    expect(await reviewPr()).toContain('✅');
    expect(askedForWords()[1].prompt).toContain('form.now has "http://192.168.1.5", which looks like a web address');
    save({ comments: [], words: Array(2).fill({ form: { why: 'Ask me@example.org about it.' } }) });
    await expect(reviewPr()).rejects.toThrow('the ending in plain words was not written');
    expect(said.join('\n')).toMatch(/This was refused, and is not posted:[\s\S]*Ask me@example\.org about it\.[\s\S]*Why:\n- form\.why has/);
    expect(comments()).toEqual([]);
  }, 30_000);

  it('refuses an unknown category or impact and asks once more', async () => {
    save({ words: [{ form: { category: 'chore' } }] });
    expect(await reviewPr()).toContain('✅');
    expect(askedForWords()[1].prompt).toContain('form.category is not one of feature, fix, improvement, internal');
  }, 30_000);

  it('says so when it cannot be posted, and keeps the rest', async () => {
    save({ commentsRefused: true });
    await expect(reviewPr()).rejects.toThrow(/plain words was not written: gh api[\s\S]*does only this the next time/);
    expect(said.join('\n')).toContain(NONE);
    save({ commentsRefused: false });
    expect(await reviewPr()).toContain('✅');
    expect(asked()).toHaveLength(1);
  }, 30_000);

  it('is not posted when a push came meanwhile, and not twice when two runs write it', async () => {
    save({ words: [{ meanwhile: { pr: { ...world.pr, head: { ...world.pr.head, sha: 'b'.repeat(40) } } } }] });
    await expect(reviewPr()).rejects.toThrow(/a new commit was pushed[\s\S]*Now this comes first: ❌ No review of bbbbbbb yet/);
    expect(comments()).toEqual([]);
    save({ pr: world.pr });
    await reviewPr();
    const others = comments();
    save({ comments: [], words: [{ meanwhile: { comments: others } }] });
    expect(await reviewPr()).toContain('✅');
    expect(comments()).toEqual(others);
  }, 30_000);

  it('is still posted when the pull request was merged meanwhile, so that it can be found later', async () => {
    save({ words: [{ meanwhile: { pr: { ...world.pr, state: 'closed', merged: true } } }] });
    await reviewPr();
    expect(plainWordsFrom(comments(), 7)).not.toBe(null);
  }, 30_000);

  describe('of a pull request that is merged', () => {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: process.env.FAKE_REPO, encoding: 'utf8' }).trim();
    const merged = (...how) => {
      git('merge', '--quiet', ...how, 'work');
      if (how.includes('--squash')) git('commit', '--quiet', '-m', 'a, squashed');
      const merge_commit_sha = git('rev-parse', 'HEAD');
      writeFileSync(join(process.env.FAKE_REPO, 'later.txt'), 'later\n');
      git('add', '.');
      git('commit', '--quiet', '-m', 'later');
      save({ pr: { ...world.pr, state: 'closed', merged: true, merge_commit_sha } });
    };

    it.each([[['--no-ff', '-m', 'merge']], [['--squash']]])('is written afterwards from what was merged, with no review and whatever the reviews say: %j', async (how) => {
      merged(...how);
      save({ evidence: true });
      const told = await reviewPr('--explain');
      expect(told).toContain('🎉 The ending of #7, which is merged, is there: https://example.test/words');
      expect(told).not.toMatch(/❌|✅ Nothing/);
      expect(asked()).toHaveLength(0);
      expect(reviews()).toEqual([]);
      expect(askedForWords()[0].files).toBe(false);
      expect(askedForWords()[0].prompt).toContain('This is merged already. It may');
      expect(askedForWords()[0].prompt).toMatch(/\+a\n/);
      expect(askedForWords()[0].prompt).not.toContain('+later');
      expect(askedForWords()[0].prompt).toContain('- badge-shows (screenshot): The lock badge shows on the player\n  - No judgement of it counts today, so it is not known whether it was proven.');
      expect(comments()[0].body).toContain('after it was merged. It is not a review.');
      expect(plainWordsFrom(comments(), 7)).toMatchObject({ commit: world.pr.head.sha });
      save({ words: [{ form: { title: 'Better words' } }] });
      await reviewPr('--explain');
      expect(comments()).toMatchObject([{ body: expect.stringContaining('Better words') }]);
    }, 30_000);

    it('is still not reviewed, says how to try again, and one that was closed gets none', async () => {
      merged('--no-ff', '-m', 'merge');
      await expect(reviewPr()).rejects.toThrow('is closed');
      save({ words: [{ fails: true }, { fails: true }] });
      await expect(reviewPr('--explain')).rejects.toThrow(/was not written: no usable review[\s\S]*To try again: review-pr 7 --explain/);
      save({ pr: { ...world.pr, merged: false } });
      await expect(reviewPr('--explain')).rejects.toThrow('is closed');
      save({ pr: { ...world.pr, merged: true, author_association: 'NONE', user: { login: 'other' } } });
      await expect(reviewPr('--explain')).rejects.toThrow('not by the owner');
      expect(comments()).toEqual([]);
    }, 30_000);
  });

  it('is shown and not posted in a dry run', async () => {
    expect(await reviewPr('--explain', '--dry-run')).toContain('## 🎉 In plain words: A badge you can see');
    expect(asked()).toHaveLength(0);
    expect(comments()).toEqual([]);
  });
});

describe('review-pr --wait', () => {
  const going = () => [{ ...world.runs[0], status: 'in_progress', conclusion: null }];
  const ended = (conclusion = 'success') => [{ ...world.runs[0], status: 'completed', conclusion }];

  it('reviews the code, waits until CI is done, and judges the claims', async () => {
    save({ runs: going(), later: [{}, {}, { runs: ended() }] });
    expect(await reviewPr('--wait')).toContain('✅ Nothing left to deal with (round 1, 1 claim proven)');
    expect(asked().map(({ prompt }) => prompt.split('\n')[0])).toEqual(['# Review one pull request', '# Judge the evidence for one pull request']);
    expect(said.join('\n')).not.toContain('🛑');
    expect(await reviewPr('--wait')).toContain('judged already');
    expect(asked()).toHaveLength(2);
  }, 30_000);

  it('waits for CI too when there is nothing to judge, and says which job ended red', async () => {
    save({ evidence: false, runs: going(), later: [{}, { runs: ended('failure') }], jobs: [{ name: 'unit', conclusion: 'failure', html_url: 'https://example.test/job' }, { name: 'lint', conclusion: 'success' }] });
    const told = await reviewPr('--wait');
    expect(told).toContain('has no ending in plain words yet');
    expect(told).toContain('🔴 CI ended red: unit of CI (failure): https://example.test/job');
    expect(told).not.toContain('lint');
  }, 30_000);

  it('writes the ending in plain words last, when CI is green', async () => {
    save({ evidence: false, runs: going(), later: [{}, { runs: ended() }] });
    expect(await reviewPr('--wait')).toContain('✅ Nothing left to deal with (round 1)');
    expect(everyAsked().map(({ prompt }) => prompt.split('\n')[0])).toEqual(['# Review one pull request', '# Tell people what one pull request changes']);
    expect(comments()).toHaveLength(1);
  }, 30_000);

  it('writes no ending while CI is red, says so, and writes it on the next run without --wait', async () => {
    save({ evidence: false, runs: ended('failure') });
    const told = await reviewPr('--wait');
    expect(told).toMatch(/has no ending in plain words yet[\s\S]*🔴 CI ended red[\s\S]*🛑 It stopped: CI ended red, so the ending in plain words waits/);
    expect(comments()).toEqual([]);
    expect(await reviewPr()).toContain('✅');
    expect(comments()).toHaveLength(1);
  }, 30_000);

  it('lets the newest version write the ending when the tool moved on', async () => {
    mkdirSync(join(folder, 'newer/review'), { recursive: true });
    writeFileSync(join(folder, 'newer/review/review.mjs'), 'export const run = async (args, commit, { head }) => console.log(`newer: ${args.join(" ")} for ${head}`);\n');
    save({ evidence: false });
    const newest = () => ({ folder: join(folder, 'newer'), commit: 'f'.repeat(40) });
    expect(await reviewPrWith({ newest }, '--wait')).toBe(`newer: 7 --repo ${REPO} --with claude --wait for ${world.pr.head.sha}`);
    expect(comments()).toEqual([]);
  }, 30_000);

  it('still judges what a red run made', async () => {
    save({ runs: ended('failure') });
    const told = await reviewPr('--wait');
    expect(asked()).toHaveLength(2);
    expect(told).toContain('has no ending in plain words yet');
    expect(told).toContain('🔴 CI ended red: CI of CI (failure)');
  }, 30_000);

  it('names a run that waits for an approval, and does not wait for it', async () => {
    const waiting = (over) => ({ ...world.runs[0], id: 2, name: 'Deploy', workflow_id: 2, status: 'waiting', conclusion: null, html_url: 'https://example.test/runs/2', ...over });
    save({ runs: [...ended(), waiting()] });
    const told = await reviewPr('--wait');
    expect(told).toContain('1 claim proven');
    expect(told).toContain('✋ Deploy waits for an approval: https://example.test/runs/2');
    save({ runs: [...going(), world.runs[1]] });
    expect(await reviewPrWith({ maxMs: 0 }, '--wait')).toMatch(/✋ Deploy waits[\s\S]*🛑 It stopped: the limit is over/);
  }, 30_000);

  it('stops at once when something blocks, and does not look at CI', async () => {
    save({ runs: going(), later: [{ runs: ended() }], looks: [['minor']] });
    expect(await reviewPr('--wait')).toMatch(/r1#1[\s\S]*🛑 It stopped: something blocks/);
    expect(JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8')).later).toHaveLength(1);
    expect(asked()).toHaveLength(1);
  }, 30_000);

  it('stops when a new commit is pushed, or the pull request is merged or closed', async () => {
    const { pr } = world;
    const changes = [
      [{ head: { ...pr.head, sha: 'b'.repeat(40) } }, 'a new commit was pushed', 'No review of bbbbbbb yet'],
      [{ state: 'closed', merged: true }, '#7 was merged', '1 claim not judged'],
      [{ state: 'closed', merged: false }, '#7 was closed', '1 claim not judged'],
    ];
    await reviewPr();
    for (const [over, why, description] of changes) {
      save({ pr, runs: going(), later: [{ pr: { ...pr, ...over } }] });
      const told = await reviewPr('--wait');
      expect(told).toContain(`🛑 It stopped: ${why}`);
      expect(told).toContain(description);
    }
    expect(asked()).toHaveLength(1);
  }, 30_000);

  it('stops at the limit, or when CI never starts, and names what was still going', async () => {
    save({ runs: going() });
    expect(await reviewPrWith({ maxMs: 0 }, '--wait')).toMatch(/🛑 It stopped: the limit is over, and CI is not done \(CI: https:\/\/example\.test\/runs\/1\)\. Run review-pr 7 again/);
    save({ jobs: [{ name: 'unit', conclusion: 'failure', html_url: 'https://example.test/job' }, { name: 'build', conclusion: null }] });
    const told = await reviewPrWith({ maxMs: 0 }, '--wait');
    expect(told).toMatch(/🔴 CI ended red: unit of CI \(failure\): https:\/\/example\.test\/job[\s\S]*🛑 It stopped: the limit is over/);
    expect(told).not.toContain('build');
    save({ runs: [] });
    expect(await reviewPrWith({ startMs: 0 }, '--wait')).toContain('🛑 It stopped: CI did not start on');
    expect(asked()).toHaveLength(1);
  }, 30_000);

  it('goes on when GitHub does not answer for a while', async () => {
    save({ hiccups: 7 });
    expect(await reviewPr('--wait')).toContain('1 claim proven');
    expect(console.error.mock.calls.flat().join('\n')).toContain('could not look at CI, so it tries again');
  }, 30_000);

  it('looks at the claims first when they were edited meanwhile', async () => {
    save({ runs: going(), later: [{ pr: { ...world.pr, body: BODY.replace('shows on', 'is on') } }, { runs: ended() }] });
    expect(await reviewPr('--wait')).toContain('✅ Nothing left to deal with (round 2, 1 claim proven)');
    expect(asked().map(({ prompt }) => prompt.split('\n')[0])).toEqual(['# Review one pull request', '# Look at the claims of one pull request', '# Judge the evidence for one pull request']);
  }, 30_000);

  it('lets the newest version go on when the tool moved while it waited', async () => {
    mkdirSync(join(folder, 'newer/review'), { recursive: true });
    writeFileSync(join(folder, 'newer/review/review.mjs'), 'export const run = async (args, commit, { head, until }) => console.log(`newer: ${args.join(" ")} by ${commit} for ${head}, ${until > Date.now() && until <= Date.now() + 90_000 ? "until the same limit" : until}`);\n');
    const newest = () => ({ folder: join(folder, 'newer'), commit: 'f'.repeat(40) });
    expect(await reviewPrWith({ newest, maxMs: 90_000 }, '--again', '--wait')).toBe(`newer: 7 --repo ${REPO} --with claude --wait by ${'f'.repeat(40)} for ${world.pr.head.sha}, until the same limit`);
    expect(asked()).toHaveLength(1);
  }, 30_000);

  describe('when the tool moved during the first review', () => {
    const NEWER = 'f'.repeat(40);
    const newer = () => ({ folder: join(folder, 'newer'), commit: NEWER });
    const serious = () => save({ looks: Array(9).fill(['major']) });
    beforeEach(() => {
      mkdirSync(join(folder, 'newer/review'), { recursive: true });
      writeFileSync(join(folder, 'newer/review/review.mjs'), 'export const run = async (args, commit, { head, until }) => console.log(`newer: ${args.join(" ")} by ${commit} for ${head}, until ${until}`);\n');
    });

    it('lets the newest version do the next look, with --wait and without', async () => {
      serious();
      const until = Date.now() + 90_000;
      expect(await reviewPrWith({ newest: newer, until }, '--wait')).toBe(`newer: 7 --repo ${REPO} --with claude --wait by ${NEWER} for ${world.pr.head.sha}, until ${String(until)}`);
      expect(asked()).toHaveLength(1);
      expect(reviews()).toHaveLength(1);
      save({ reviews: [] });
      expect(await reviewPrWith({ newest: newer })).toBe(`newer: 7 --repo ${REPO} --with claude by ${NEWER} for ${world.pr.head.sha}, until null`);
      expect(asked()).toHaveLength(2);
    }, 30_000);

    it('lets it go on after a look that was posted too late to count', async () => {
      serious();
      save({ toolMovedAt: new Date(Date.now() + 30 * 60_000).toISOString() });
      const late = () => {
        const answers = [{ commit: TOOL }];
        return { newest: () => answers.shift() ?? newer() };
      };
      expect(await reviewPrWith(late(), '--wait')).toContain(`newer: 7 --repo ${REPO} --with claude --wait by ${NEWER}`);
      expect(asked()).toHaveLength(2);
      save({ reviews: [] });
      expect(await reviewPrWith(late())).toBe(`newer: 7 --repo ${REPO} --with claude by ${NEWER} for ${world.pr.head.sha}, until null`);
      expect(asked()).toHaveLength(4);
    }, 30_000);
  });

  it('hands over the commit it was asked to review, not one that was pushed while it posted', async () => {
    mkdirSync(join(folder, 'newer/review'), { recursive: true });
    writeFileSync(join(folder, 'newer/review/review.mjs'), 'export const run = async (args, commit, { head }) => console.log(`newer for ${head}`);\n');
    const newest = () => ({ folder: join(folder, 'newer'), commit: 'f'.repeat(40) });
    save({ pushedAfterPosting: 'b'.repeat(40) });
    expect(await reviewPrWith({ newest }, '--wait')).toBe(`newer for ${world.pr.head.sha}`);
    expect(asked()).toHaveLength(1);
  }, 30_000);

  it('reviews nothing when a new commit was pushed while the newest version took over', async () => {
    const told = await reviewPrWith({ head: 'b'.repeat(40) }, '--wait');
    expect(told).toContain('🛑 It stopped: a new commit was pushed');
    expect(asked()).toHaveLength(0);
    expect(await reviewPrWith({ head: world.pr.head.sha }, '--wait')).toContain('1 claim proven');
  }, 30_000);

  it('keeps the limit that another version hands over, also after a review of its own', async () => {
    save({ runs: going() });
    expect(await reviewPrWith({ head: world.pr.head.sha, until: Date.now() }, '--wait')).toContain('🛑 It stopped: the limit is over');
    expect(asked()).toHaveLength(1);
  }, 30_000);

  it('goes on itself when it cannot find out which version is the newest', async () => {
    const newest = () => {
      throw new Error('could not find out which version is the newest');
    };
    expect(await reviewPrWith({ newest }, '--wait')).toContain('1 claim proven');
  }, 30_000);

  it('ends cleanly at a signal while it waits', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const listening = process.listenerCount('SIGTERM');
    await reviewPr();
    save({ runs: going() });
    const waiting = reviewPrWith({ maxMs: 2_000 }, '--wait');
    await vi.waitFor(() => expect(console.error.mock.calls.flat().join('\n')).toContain('waiting for CI on'), 5_000);
    process.listeners('SIGTERM').at(-1)('SIGTERM');
    expect(exit).toHaveBeenCalledWith(143);
    await waiting;
    expect(process.listenerCount('SIGTERM')).toBe(listening);
  }, 30_000);

  it('does not go with a dry run', async () => {
    await expect(reviewPr('--wait', '--dry-run')).rejects.toThrow('--dry-run');
    expect(asked()).toHaveLength(0);
  });
});
