import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { policy } from '../lib/form.mjs';
import { gitLimit, onceMoreWhenLate, reasonOf } from './git.mjs';
import { log } from './log.mjs';

const { repo, branch } = policy.tool;
const ADDRESS = `https://github.com/${repo}`;
export const HERE = realpathSync(fileURLToPath(new URL('..', import.meta.url)));

function git(cwd, ...args) {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  return onceMoreWhenLate(`git ${args[0]}`, () =>
    execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: gitLimit(), env: { ...env, GIT_TERMINAL_PROMPT: '0' } }).trim(),
  );
}

function newestCommit() {
  try {
    const [commit] = git(tmpdir(), 'ls-remote', ADDRESS, `refs/heads/${branch}`).split('\t');
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${ADDRESS} names no ${branch}`);
    return commit;
  } catch (error) {
    throw new Error(`could not find out which version of review-pr is the newest, so nothing was reviewed: ${reasonOf(error)}`);
  }
}

function isExactly(folder, commit) {
  try {
    return (
      realpathSync(git(folder, 'rev-parse', '--show-toplevel')) === realpathSync(folder) &&
      git(folder, 'rev-parse', 'HEAD') === commit &&
      git(folder, 'status', '--porcelain') === ''
    );
  } catch {
    return false;
  }
}

function fetchInto(folder, commit) {
  const parent = join(folder, '..');
  mkdirSync(parent, { recursive: true });
  const fresh = mkdtempSync(join(parent, 'new-'));
  try {
    git(fresh, 'init', '--quiet');
    git(fresh, 'fetch', '--quiet', '--depth=1', ADDRESS, commit);
    git(fresh, 'checkout', '--quiet', '--detach', commit);
    renameSync(fresh, folder);
  } catch (error) {
    if (!isExactly(folder, commit)) throw new Error(`could not get the newest version of review-pr, so nothing was reviewed: ${reasonOf(error)}`);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

export function newestTool() {
  const commit = newestCommit();
  if (isExactly(HERE, commit)) return { folder: HERE, commit };
  const folder = join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'review-pr', commit);
  log(`${HERE} is not the newest version, ${commit.slice(0, 7)}, so that one runs instead, from ${folder}`);
  if (!existsSync(folder)) fetchInto(folder, commit);
  if (!isExactly(folder, commit)) throw new Error(`${folder} was changed, so nothing was reviewed. Remove that folder and run this again`);
  return { folder, commit };
}
