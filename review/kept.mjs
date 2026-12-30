import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { BY_ITSELF } from '../lib/carried.mjs';
import { policy } from '../lib/form.mjs';
import { short } from '../lib/judge.mjs';
import { gitIn, onceMoreWhenLate, reasonOf, sh, wasLate } from './git.mjs';
import { log } from './log.mjs';

const BASE = 'refs/kept/base/';
const DEFAULT = 'refs/kept/default';
const TAKEN = '75';
const LEFT_BEHIND_MS = 6 * 60 * 60_000;

export function placeOf(repo) {
  return join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'review-pr', 'repositories', `${repo}.git`);
}

const whichOne = (kept) => statSync(kept, { throwIfNoEntry: false })?.ino;

function clearWhatWasLeft(folder) {
  const old = (path) => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > LEFT_BEHIND_MS;
  for (const path of readdirSync(folder).filter((name) => name.startsWith('new-')).map((name) => join(folder, name)).filter(old)) {
    log(`${path} was left by a run that was stopped, so it is removed`);
    rmSync(path, { recursive: true, force: true });
  }
}

function make(repo, kept, instead) {
  mkdirSync(dirname(kept), { recursive: true });
  clearWhatWasLeft(dirname(kept));
  const beside = mkdtempSync(join(dirname(kept), 'new-'));
  try {
    sh('git', ['clone', '--quiet', '--bare', '-c', 'credential.helper=!gh auth git-credential', `https://github.com/${repo}.git`, join(beside, 'copy')]);
    if (whichOne(kept) !== instead) return;
    if (instead) renameSync(kept, join(beside, 'old'));
    renameSync(join(beside, 'copy'), kept);
  } catch (error) {
    if (error.code !== 'ENOTEMPTY') throw error;
  } finally {
    rmSync(beside, { recursive: true, force: true });
  }
}

function needsFlock() {
  try {
    sh('flock', ['--version']);
  } catch (error) {
    if (error.code === 'ENOENT' || error.status === 127) throw new Error('review-pr needs the commands timeout (coreutils) and flock (util-linux 2.34 or later), so nothing was done');
    throw error;
  }
}

function isDamaged(kept) {
  try {
    sh('git', ['--git-dir', kept, 'fsck', '--no-dangling', '--no-progress']);
    return false;
  } catch (error) {
    if (!wasLate(error)) return failedInGit(error);
    log(`that is not known, because ${error.message}`);
    return false;
  }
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

const gitOf = (kept) => gitIn(undefined, { before: ['--git-dir', kept] });

const IF_FREE = ['--nonblock', '--conflict-exit-code', TAKEN];
const underTheLock = (kept, ...how) => ['--no-fork', ...how, `${kept}.lock`, 'git', '--git-dir', kept];

function aloneIn(kept, settings) {
  const locked = (...how) => gitIn(undefined, { command: 'flock', before: [...underTheLock(kept, ...how), ...settings] });
  return (...args) => {
    try {
      return locked(...IF_FREE)(...args);
    } catch (error) {
      if (String(error.status) !== TAKEN) throw error;
      log(`another review is at work in ${kept}, so this one waits for it`);
      return locked()(...args);
    }
  };
}

function openCopy(repo, pr, kept) {
  const git = gitOf(kept);
  const alone = aloneIn(kept, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false']);
  const fetch = (...what) => alone('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', ...what);
  const base = pr.merged ? pr.merge_commit_sha : `+refs/heads/${pr.base.ref}:${BASE}${pr.base.ref}`;
  fetch(pr.head.sha, base, `+HEAD:${DEFAULT}`);
  const start = git('merge-base', pr.merged ? `${pr.merge_commit_sha}^1` : `${BASE}${pr.base.ref}`, pr.head.sha);
  if (start === pr.head.sha) throw new Error(`#${String(pr.number)} has nothing that ${pr.base.ref} does not have already`);
  return { git, fetch, start, newest: DEFAULT, putTree: (code) => putTree({ alone, code, sha: pr.head.sha }) };
}

export function withGitAlone(repo, pr, use) {
  return withCopy(repo, pr, () => use(gitIn(undefined, { before: ['--git-dir', placeOf(repo)], env: BY_ITSELF }), `${BASE}${pr.base.ref}`));
}

const failedInGit = (error) => typeof error.status === 'number';

export function withCopy(repo, pr, use) {
  needsFlock();
  const kept = placeOf(repo);
  const found = whichOne(kept);
  const makeIt = () => onceMoreWhenLate(`the copy of ${repo}`, () => make(repo, kept, found));
  if (!found) {
    log(`there is no copy of ${repo} here yet, so it is fetched once and kept in ${kept}`);
    makeIt();
  }
  try {
    return use(openCopy(repo, pr, kept));
  } catch (error) {
    if (!found || !failedInGit(error)) throw error;
    log(`git failed for ${repo}, so it is tried once more: ${reasonOf(error)}`);
    try {
      return use(openCopy(repo, pr, kept));
    } catch (again) {
      if (!failedInGit(again)) throw again;
      log('it failed again, so it looks whether the kept copy is damaged, which can take a while');
      if (!isDamaged(kept)) throw again;
    }
    log(`the kept copy of ${repo} is damaged, so it is made anew`);
    makeIt();
    return use(openCopy(repo, pr, kept));
  }
}

export function tidy(repo) {
  const kept = placeOf(repo);
  if (!existsSync(kept)) return;
  try {
    clearWhatWasLeft(dirname(kept));
    log(`tidies the kept copy of ${repo}, if it needs it`);
    sh('flock', [...underTheLock(kept, ...IF_FREE), '-c', 'gc.autoDetach=false', 'gc', '--auto', '--quiet']);
  } catch (error) {
    if (String(error.status) === TAKEN) log('another review is at work in it, so it is tidied another time');
    else log(`the kept copy of ${repo} could not be tidied, which does no harm: ${reasonOf(error)}`);
  }
}

function holdsExactly(git, sha) {
  try {
    return git('rev-parse', 'HEAD') === sha && git('--no-optional-locks', 'status', '--porcelain') === '';
  } catch {
    return false;
  }
}

function putTree({ alone, code, sha }) {
  const git = gitIn(code);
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
