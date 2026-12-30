import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { policy } from '../lib/form.mjs';
import { short } from '../lib/judge.mjs';
import { onceMoreWhenLate, reasonOf, sh, wasLate } from './git.mjs';
import { log } from './log.mjs';

const BASE = 'refs/kept/base/';
const DEFAULT = 'refs/kept/default';

export function placeOf(repo) {
  return join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'review-pr', 'repositories', `${repo}.git`);
}

const whichOne = (kept) => statSync(kept, { throwIfNoEntry: false })?.ino;

function make(repo, kept, instead) {
  mkdirSync(dirname(kept), { recursive: true });
  const beside = mkdtempSync(join(dirname(kept), 'new-'));
  try {
    sh('gh', ['repo', 'clone', repo, join(beside, 'copy'), '--', '--quiet', '--bare']);
    if (whichOne(kept) !== instead) return;
    if (instead) renameSync(kept, join(beside, 'old'));
    renameSync(join(beside, 'copy'), kept);
  } catch (error) {
    if (error.code !== 'ENOTEMPTY') throw error;
  } finally {
    rmSync(beside, { recursive: true, force: true });
  }
}

function runIn(folder, name = 'git', before = []) {
  return (...args) => onceMoreWhenLate(`git ${args.find((arg) => /^[a-z]/.test(arg))}`, () => sh(name, [...before, ...args], folder));
}

export function changeIn(git, from, to) {
  const diff = (...args) => git('-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', ...args);
  const leftOut = ['--', '.', ...policy.leftOutOfTheDiff.map((pattern) => `:(exclude,glob)**/${pattern}`)];
  return {
    files: () => diff('--name-only', '--diff-filter=d', from, to).split('\n').filter(Boolean),
    stat: (...how) => diff('--stat', ...how, from, to),
    text: (...how) => diff(...how, from, to, ...leftOut),
  };
}

export function keptCopy(repo, pr) {
  const kept = placeOf(repo);
  const git = runIn(kept, 'git', ['--git-dir', kept]);
  const alone = runIn(undefined, 'flock', ['--no-fork', `${kept}.lock`, 'git', '--git-dir', kept, '-c', 'gc.auto=0', '-c', 'maintenance.auto=false']);
  const found = whichOne(kept);
  const makeIt = () => onceMoreWhenLate(`the copy of ${repo}`, () => make(repo, kept, found));
  const fetch = (...what) => alone('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', ...what);
  const base = pr.merged ? pr.merge_commit_sha : `+refs/heads/${pr.base.ref}:${BASE}${pr.base.ref}`;
  const bring = () => {
    fetch(pr.head.sha, base, `+HEAD:${DEFAULT}`);
    return git('merge-base', pr.merged ? `${pr.merge_commit_sha}^1` : `${BASE}${pr.base.ref}`, pr.head.sha);
  };
  if (!found) {
    log(`there is no copy of ${repo} here yet, so it is fetched once and kept in ${kept}`);
    makeIt();
  }
  let start;
  try {
    start = bring();
  } catch (error) {
    if (!found || wasLate(error)) throw error;
    log(`the kept copy of ${repo} did not do, so it is made anew: ${reasonOf(error)}`);
    makeIt();
    start = bring();
  }
  if (start === pr.head.sha) throw new Error(`#${String(pr.number)} has nothing that ${pr.base.ref} does not have already`);
  return { git, fetch, start, newest: DEFAULT, putTree: (code) => putTree({ alone, code, sha: pr.head.sha }) };
}

function holdsExactly(git, sha) {
  try {
    return git('rev-parse', 'HEAD') === sha && git('--no-optional-locks', 'status', '--porcelain') === '';
  } catch {
    return false;
  }
}

function putTree({ alone, code, sha }) {
  const git = runIn(code);
  if (existsSync(code)) {
    if (holdsExactly(git, sha)) return git;
    rmSync(code, { recursive: true, force: true });
  }
  alone('worktree', 'prune');
  alone('worktree', 'add', '--quiet', '--force', '--no-checkout', '--detach', code, sha);
  git('reset', '--quiet', '--hard', sha);
  if (git('rev-parse', 'HEAD') !== sha) throw new Error(`what was written for the review is not ${short(sha)}, which GitHub names, so nothing was reviewed`);
  return git;
}
