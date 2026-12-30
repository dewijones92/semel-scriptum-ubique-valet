import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { sh } from '../../review/git.mjs';
import { BY_ITSELF, reviewedBefore, withCarried } from '../carried.mjs';
import { encode, newRecord, policy } from '../form.mjs';

const TABLE = 'docs/list.md';
const TOOL = 'd'.repeat(40);

let repo;
let bare;
let reviewed;

const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const alone = (...args) => sh('git', ['--git-dir', bare, ...args], bare, { env: BY_ITSELF });
const head = () => git('rev-parse', 'HEAD');

function write(files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
}

function commit(files, message = 'a commit') {
  write(files);
  git('add', '--all');
  git('commit', '--quiet', '--allow-empty', '-m', message);
  return head();
}

function onMain(files) {
  git('switch', '--quiet', 'main');
  const sha = commit(files);
  git('switch', '--quiet', 'work');
  return sha;
}

function merge({ what = ['main'], byHand = () => undefined } = {}) {
  try {
    git('merge', '--quiet', '--no-ff', '--no-commit', ...what);
  } catch {
    git('add', '--all');
  }
  byHand();
  git('add', '--all');
  git('commit', '--quiet', '--no-edit', '--allow-empty');
  return head();
}

const carried = (over = {}) => reviewedBefore(alone, { head: head(), base: git('rev-parse', 'main'), reviewed: new Set([reviewed]), ...over });
const aClash = () => {
  commit({ [TABLE]: 'one\nmine\n' });
  reviewed = head();
  onMain({ [TABLE]: 'one\ntheirs\n' });
};
const bothRows = () => write({ [TABLE]: 'one\nmine\ntheirs\n' });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'carried-'));
  bare = mkdtempSync(join(tmpdir(), 'carried-bare-'));
  git('init', '--quiet', '-b', 'main');
  git('init', '--quiet', '--bare', bare);
  writeFileSync(join(bare, 'objects/info/alternates'), `${join(repo, '.git/objects')}\n`);
  commit({ 'src/a.mjs': 'a\n', [TABLE]: 'one\n', 'src/long.mjs': 'x\n'.repeat(40) });
  git('switch', '--quiet', '-c', 'work');
  reviewed = commit({ 'src/mine.mjs': 'mine\n' });
});

describe('a merge of the base branch keeps the review', () => {
  it('when git itself merges it so', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    const merged = merge();
    expect(carried()).toEqual({ from: reviewed, commits: [merged] });
  });

  it('when a document clashed and was put right by hand', () => {
    aClash();
    const merged = merge({ byHand: bothRows });
    expect(carried()).toEqual({ from: reviewed, commits: [merged] });
  });

  it('over several of them, and not over more than the limit', () => {
    const merged = [1, 2, 3].map((turn) => (onMain({ [`src/${String(turn)}.mjs`]: 'x\n' }), merge()));
    expect(carried()).toEqual({ from: reviewed, commits: merged.reverse() });
    for (let turn = 4; turn <= policy.mergesOfTheBase.maxSteps + 1; turn++) (onMain({ [`src/${String(turn)}.mjs`]: 'x\n' }), merge());
    expect(carried()).toBe(null);
  }, 60_000);

  it('also when the base branch went on since, and when the branch was force-pushed back to it', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    const merged = merge();
    commit({ 'src/other.mjs': 'other\n' });
    git('reset', '--quiet', '--hard', merged);
    onMain({ 'src/later.mjs': 'later\n' });
    expect(carried()).toEqual({ from: reviewed, commits: [merged] });
  });
});

describe('it does not keep the review', () => {
  const never = (name, make) =>
    it(name, () => {
      make();
      expect(carried()).toBe(null);
    });

  never('for an ordinary commit', () => commit({ [TABLE]: 'one\nmore\n' }));

  never('when code was changed by hand in the merge', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge({ byHand: () => write({ 'src/mine.mjs': 'something else\n' }) });
  });

  never('when a file was added by hand in the merge', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge({ byHand: () => write({ 'src/extra.mjs': 'extra\n' }) });
  });

  never('when what the base branch brought was left out by hand', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge({ byHand: () => rmSync(join(repo, 'src/theirs.mjs')) });
  });

  never('when a document was changed by hand where git had no clash', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge({ byHand: () => write({ [TABLE]: 'one\nslipped in\n' }) });
  });

  never('when code was changed by hand beside a document that clashed', () => {
    aClash();
    merge({ byHand: () => (bothRows(), write({ 'src/a.mjs': 'slipped in\n' })) });
  });

  for (const [what, resolve] of [['put right by hand', () => write({ 'src/a.mjs': 'both\n' })], ['left with the marks of the clash', () => undefined]])
    never(`when code clashed and was ${what}`, () => {
      reviewed = commit({ 'src/a.mjs': 'mine\n' });
      onMain({ 'src/a.mjs': 'theirs\n' });
      merge({ byHand: resolve });
    });

  never('when more than two branches were merged at once', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    git('switch', '--quiet', '-c', 'third', 'main~1');
    commit({ 'src/third.mjs': 'third\n' });
    git('switch', '--quiet', 'main');
    git('merge', '--quiet', '--no-ff', '--no-edit', 'third');
    git('switch', '--quiet', 'work');
    merge({ what: ['main^1', 'third'] });
    expect(git('rev-list', '--parents', '--max-count=1', 'HEAD').split(' ')).toHaveLength(4);
  });

  never('when another branch was merged', () => {
    git('switch', '--quiet', '-c', 'other', 'main');
    commit({ 'src/other.mjs': 'not reviewed\n' });
    git('switch', '--quiet', 'work');
    merge({ what: ['other'] });
  });

  never('when a half-done commit of a branch was merged that is on the base branch by now', () => {
    git('switch', '--quiet', '-c', 'other', 'main');
    const halfDone = commit({ 'src/other.mjs': 'half done\n' });
    commit({ 'src/other.mjs': 'done\n' });
    git('switch', '--quiet', 'main');
    git('merge', '--quiet', '--no-ff', '--no-edit', 'other');
    git('switch', '--quiet', 'work');
    merge({ what: [halfDone] });
  });

  never('when the reviewed commit was merged into the base branch, and not the other way round', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    git('switch', '--quiet', '-C', 'work', 'main');
    git('merge', '--quiet', '--no-ff', '--no-edit', reviewed);
  });

  never('when the branch was force-pushed, so that the reviewed commit is not in it', () => {
    git('commit', '--quiet', '--amend', '-m', 'the same in other words');
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge();
  });

  never('when there is a commit of its own between the merges', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge();
    commit({ 'src/own.mjs': 'own\n' });
    onMain({ 'src/more.mjs': 'more\n' });
    merge();
  });

  never('when a merge further back was changed by hand', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge({ byHand: () => write({ 'src/extra.mjs': 'extra\n' }) });
    onMain({ 'src/more.mjs': 'more\n' });
    merge();
  });

  never('when code was moved into the documents by hand', () => {
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge({ byHand: () => renameSync(join(repo, 'src/long.mjs'), join(repo, 'docs/long.md')) });
  });

  never('when the document that clashed became a link', () => {
    aClash();
    merge({ byHand: () => (rmSync(join(repo, TABLE)), symlinkSync('../src/a.mjs', join(repo, TABLE))) });
  });

  never('when the document that clashed became a program', () => {
    aClash();
    merge({ byHand: () => (bothRows(), chmodSync(join(repo, TABLE), 0o755)) });
  });

  for (const name of ['docs/CLAUDE.md', 'docs/part/Agents.md', 'docs/GEMINI.md', 'docs/.agents/rules/a.md', 'docs/.a.md', 'docs/clаude.md', 'docs/a.md.mjs', 'docs/a\nb.md', 'Docs/a.md', 'sub/docs/a.md', 'README.md', 'AGENTS.md', '.github/plain-words.md', '.github/docs/a.md'])
    never(`when the clash was in ${JSON.stringify(name)}`, () => {
      reviewed = commit({ [name]: 'mine\n' });
      onMain({ [name]: 'theirs\n' });
      merge({ byHand: () => write({ [name]: 'both\n' }) });
    });

  never('when the change itself tells git how to merge, so that a clash goes unseen', () => {
    reviewed = commit({ '.gitattributes': '*.mjs merge=union\n', 'src/a.mjs': 'a\nmine\n' });
    onMain({ 'src/a.mjs': 'a\ntheirs\n' });
    merge();
    expect(git('show', 'HEAD:src/a.mjs')).toBe('a\nmine\ntheirs');
    alone('update-ref', 'HEAD', head());
  });

  it('when the settings of the machine tell git how to merge', () => {
    reviewed = commit({ 'src/a.mjs': 'a\nmine\n' });
    onMain({ 'src/a.mjs': 'a\ntheirs\n' });
    writeFileSync(join(repo, '.git/attributes'), '*.mjs merge=union\n');
    process.env.GIT_CONFIG_PARAMETERS = `'core.attributesFile=${join(repo, '.git/attributes')}'`;
    try {
      merge();
      expect(git('show', 'HEAD:src/a.mjs')).toBe('a\nmine\ntheirs');
      expect(carried()).toBe(null);
    } finally {
      delete process.env.GIT_CONFIG_PARAMETERS;
    }
  });
});

describe('what is asked of git, and when', () => {
  const review = (sha, base = 'main', over = {}) => ({
    id: 1, author_association: 'OWNER', submitted_at: '2026-12-23T10:00:00Z', html_url: 'https://example.test/1', commit_id: sha,
    body: encode(newRecord({ number: 7, head: { sha }, base: { ref: base } }, over.id ?? 1, { family: 'claude', tool: TOOL }, { summary: 'The change is sound.', findings: [], earlier: [] })), ...over,
  });
  const said = [];
  const read = (over = {}) => ({
    pr: { number: 7, state: 'open', head: { sha: head() }, base: { ref: 'main' } },
    commits: [{ sha: head(), parents: git('rev-list', '--parents', '--max-count=1', 'HEAD').split(' ').slice(1).map((sha) => ({ sha })) }],
    reviews: [review(reviewed)], tools: [{ commit: TOOL, since: '2026-12-01T00:00:00Z' }], ...over,
  });
  const ask = (over, openGit = (pr, use) => use(alone, git('rev-parse', pr.base.ref))) => withCarried(read(over), openGit, (line) => said.push(line)).carried;
  const nobody = () => { throw new Error('nobody may ask git'); };

  beforeEach(() => {
    said.length = 0;
    onMain({ 'src/theirs.mjs': 'theirs\n' });
    merge();
  });

  it('carries a review by somebody who may, against the same base branch', () => {
    expect(ask()).toMatchObject({ from: reviewed });
    expect(said.join()).toContain('So that review goes on counting');
    git('branch', 'next', 'main');
    for (const reviews of [[], [review(reviewed, 'next')], [review(reviewed, 'main', { author_association: 'NONE' })]]) expect(ask({ reviews })).toBe(null);
    expect(ask({ pr: { number: 7, state: 'open', head: { sha: head() }, base: { ref: 'next' } } })).toBe(null);
  });

  it('asks git nothing when there is no need', () => {
    expect(ask({ reviews: [review(reviewed), review(head(), 'main', { id: 2 })] }, nobody)).toBe(null);
    expect(ask({ commits: [{ sha: head(), parents: [{ sha: reviewed }] }] }, nobody)).toBe(null);
    expect(ask({ commits: [] }, nobody)).toBe(null);
    expect(ask({ pr: { ...read().pr, state: 'closed' } }, nobody)).toBe(null);
    expect(said).toEqual([]);
  });

  it('needs a review when git fails or cannot tell', () => {
    expect(ask({}, nobody)).toBe(null);
    expect(said.join()).toContain('so it needs a review: nobody may ask git');
    const fails = (what) => (pr, use) => use((...args) => { if (args.includes(what)) throw Object.assign(new Error('broken'), { status: 128 }); return alone(...args); }, git('rev-parse', 'main'));
    for (const what of ['rev-list', 'merge-tree', 'diff-tree']) expect(ask({}, fails(what))).toBe(null);
    const says = (answer) => (pr, use) => use((...args) => { if (!args.includes('merge-tree')) return alone(...args); throw Object.assign(new Error('no'), { status: 1, stdout: answer }); }, git('rev-parse', 'main'));
    for (const answer of ['', 'nonsense', `${'a'.repeat(40)}\0`]) expect(ask({}, says(answer))).toBe(null);
  });
});
