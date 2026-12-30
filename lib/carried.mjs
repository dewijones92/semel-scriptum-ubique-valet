import { policy } from './form.mjs';
import { roundsFrom, sawTheCode } from './judge.mjs';

const { maxSteps, byHandAfterAClash, neverByHand } = policy.mergesOfTheBase;
const MOST_COMMITS_LISTED = 250;
const PLAIN_FILE = '100644';
const NO_ATTRIBUTES = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export const BY_ITSELF = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1' };

const parts = (told) => told.split('\0').filter(Boolean);
const mayBeByHand = (path) => new RegExp(byHandAfterAClash).test(path) && !new RegExp(neverByHand, 'i').test(path);

function mergeByGit(git, first, second) {
  const merge = () => {
    try {
      return { told: git('-c', `attr.tree=${NO_ATTRIBUTES}`, '-c', 'core.attributesFile=/dev/null', 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', first, second), clean: true };
    } catch (error) {
      if (error.status !== 1) throw error;
      return { told: String(error.stdout), clean: false };
    }
  };
  const { told, clean } = merge();
  const [tree, ...clashes] = parts(told);
  if (!/^[0-9a-f]{40}$/.test(tree) || clean !== (clashes.length === 0)) throw new Error('git did not say how it merges these');
  return { tree, clashes: [...new Set(clashes)] };
}

function isMergeByGit(git, commit, first, second) {
  const { tree, clashes } = mergeByGit(git, first, second);
  if (!clashes.every(mayBeByHand)) return false;
  const changed = parts(git('diff-tree', '-r', '--no-renames', '--name-only', '-z', tree, `${commit}^{tree}`));
  const modes = clashes.length > 0 ? parts(git('ls-tree', '-z', commit, '--', ...clashes)).map((entry) => entry.split(' ')[0]) : [];
  return changed.every((path) => clashes.includes(path)) && modes.every((mode) => mode === PLAIN_FILE);
}

export function reviewedBefore(git, { head, base, reviewed }) {
  const ofTheBase = new Set(git('rev-list', '--first-parent', base).split('\n'));
  const commits = [];
  let at = head;
  while (!reviewed.has(at)) {
    const [first, second, ...more] = git('rev-list', '--parents', '--max-count=1', at).split(' ').slice(1);
    if (commits.length === maxSteps || !ofTheBase.has(second) || more.length > 0 || !isMergeByGit(git, at, first, second)) return null;
    commits.push(at);
    at = first;
  }
  return commits.length > 0 ? { from: at, commits } : null;
}

export function withCarried(read, openGit, log) {
  const { pr, commits, reviews, tools } = read;
  const head = pr.head.sha;
  const rounds = roundsFrom(reviews, pr.number, tools).filter((round) => sawTheCode(round) && round.record.base === pr.base.ref);
  const reviewed = new Set(rounds.map(({ commit }) => commit));
  const newest = commits.find(({ sha }) => sha === head);
  const mayBeMerge = newest ? newest.parents?.length === 2 : commits.length >= MOST_COMMITS_LISTED;
  if (pr.state !== 'open' || reviewed.size === 0 || reviewed.has(head) || !mayBeMerge) return { ...read, carried: null };
  try {
    const carried = openGit(pr, (git, base) => reviewedBefore(git, { head, base, reviewed }));
    log(carried ? `since ${carried.from.slice(0, 7)}, which was reviewed, ${head.slice(0, 7)} only takes in ${pr.base.ref}, as git itself does it. So that review goes on counting` : `${head.slice(0, 7)} is more than ${pr.base.ref} taken into a reviewed commit, so it needs a review`);
    return { ...read, carried };
  } catch (error) {
    log(`git could not tell whether ${head.slice(0, 7)} only takes in ${pr.base.ref}, so it needs a review: ${(String(error.stderr ?? '').trim() || error.message).split('\n')[0]}`);
    return { ...read, carried: null };
  }
}
