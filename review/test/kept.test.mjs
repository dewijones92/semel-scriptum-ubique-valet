import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { keptCopy, placeOf } from '../kept.mjs';

const REPO = 'owner/repo';
const KEPT = new URL('../kept.mjs', import.meta.url).href;
const restoreEnvironment = rememberEnvironment();
const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

const FAKE_GIT = `#!/bin/sh
for name in fetch clone; do
  case " $* " in
    *" $name "*)
      echo x >> "$COUNTS/$name"
      for how in slow fails; do
        if [ -s "$COUNTS/$name-$how" ]; then
          sed -i 1d "$COUNTS/$name-$how"
          [ "$how" = fails ] && echo 'the line dropped' >&2 && exit 128
          sleep 77 &
          wait
        fi
      done ;;
  esac
done
exec '${realGit}' "$@"
`;

let folder;
let repo;

const git = (...args) => execFileSync(realGit, ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const linesIn = (name) => (existsSync(join(process.env.COUNTS, name)) ? readFileSync(join(process.env.COUNTS, name), 'utf8').split('\n').length - 1 : 0);
const clones = () => linesIn('clone');
const said = () => console.error.mock.calls.flat().join('\n');
const next = (what, times) => writeFileSync(join(process.env.COUNTS, what), 'x\n'.repeat(times));
const out = () => join(mkdtempSync(join(folder, 'out-')), 'code');

function commit(name, text = `${name}\n`) {
  writeFileSync(join(repo, name), text);
  git('add', '.');
  git('commit', '--quiet', '-m', name);
  return git('rev-parse', 'HEAD');
}

const pr = (sha, over) => ({ number: 7, head: { sha }, base: { ref: 'main' }, ...over });

function treeOf(sha, code = out()) {
  keptCopy(REPO, pr(sha)).putTree(code);
  return readdirSync(code).filter((name) => name !== '.git').sort();
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'kept-'));
  repo = join(folder, 'repo');
  mkdirSync(repo);
  mkdirSync(join(folder, 'counts'));
  writeFileSync(join(folder, 'git'), FAKE_GIT);
  chmodSync(join(folder, 'git'), 0o755);
  Object.assign(process.env, { PATH: `${folder}:${process.env.PATH}`, COUNTS: join(folder, 'counts'), XDG_CACHE_HOME: join(folder, 'cache'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`, GIT_CONFIG_VALUE_0: `https://github.com/${REPO}.git` });
  git('init', '--quiet', '-b', 'main');
  commit('base');
  git('switch', '--quiet', '-c', 'work');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnvironment();
});

describe('the one kept copy of a repository', () => {
  it('is made once, and only fetched into after that', () => {
    expect(treeOf(commit('first'))).toEqual(['base', 'first']);
    expect(said()).toContain(`is no copy of ${REPO} here yet`);
    expect(treeOf(commit('second'))).toEqual(['base', 'first', 'second']);
    expect(clones()).toBe(1);
    expect(existsSync(placeOf(REPO))).toBe(true);
  });

  it('sees what the base branch got meanwhile', () => {
    const first = commit('first');
    const { start } = keptCopy(REPO, pr(first));
    git('switch', '--quiet', 'main');
    const later = commit('later');
    git('switch', '--quiet', 'work');
    git('merge', '--quiet', '-m', 'merge', 'main');
    const merged = git('rev-parse', 'HEAD');
    git('switch', '--quiet', 'main');
    const after = keptCopy(REPO, pr(merged));
    expect([start, after.start]).toEqual([git('rev-parse', 'main~1'), later]);
    expect(after.git('rev-parse', after.newest)).toBe(later);
    expect(clones()).toBe(1);
  });

  it('may be thrown away or damaged at any time, and is made anew', () => {
    const sha = commit('first');
    treeOf(sha);
    rmSync(placeOf(REPO), { recursive: true });
    expect(treeOf(sha)).toEqual(['base', 'first']);
    rmSync(join(placeOf(REPO), 'HEAD'));
    expect(treeOf(sha)).toEqual(['base', 'first']);
    expect(said()).toContain(`the kept copy of ${REPO} is damaged, so it is made anew`);
    expect(clones()).toBe(3);
    expect(readdirSync(join(placeOf(REPO), '..')).sort()).toEqual(['repo.git', 'repo.git.lock']);
  });

  it('gives only the commit that GitHub names, and nothing when it is not to be had', () => {
    treeOf(commit('first'));
    expect(() => keptCopy(REPO, pr('c'.repeat(40)))).toThrow();
    expect(() => keptCopy(REPO, pr(git('rev-parse', 'main')))).toThrow('nothing that main does not have');
    expect(clones()).toBe(1);
  });

  it('is asked once more, and not made anew, when the line dropped', () => {
    treeOf(commit('first'));
    next('fetch-fails', 1);
    expect(treeOf(commit('second'))).toEqual(['base', 'first', 'second']);
    expect(said()).toContain(`the newest of ${REPO} did not come, so it is asked for once more: the line dropped`);
    next('fetch-fails', 9);
    expect(() => keptCopy(REPO, pr(git('rev-parse', 'HEAD')))).toThrow('the line dropped');
    expect(clones()).toBe(1);
  });

  it('is made anew when something in it is lost', () => {
    const sha = commit('first');
    treeOf(sha);
    rmSync(join(placeOf(REPO), 'objects'), { recursive: true });
    mkdirSync(join(placeOf(REPO), 'objects'));
    expect(treeOf(sha)).toEqual(['base', 'first']);
    expect(clones()).toBe(2);
  });

  it('clears what a run that was killed left behind long ago, and nothing of one that is at work', () => {
    const beside = join(placeOf(REPO), '..');
    for (const name of ['new-old', 'new-now']) mkdirSync(join(beside, name, 'copy'), { recursive: true });
    const yesterday = Date.now() / 1000 - 86_400;
    utimesSync(join(beside, 'new-old'), yesterday, yesterday);
    treeOf(commit('first'));
    expect(readdirSync(beside).sort()).toEqual(['new-now', 'repo.git', 'repo.git.lock']);
    expect(said()).toContain('new-old was left by a run that was stopped');
  });

  it('waits for another one that is fetching, and says so', async () => {
    const sha = commit('first');
    treeOf(sha);
    const holds = spawn('flock', [`${placeOf(REPO)}.lock`, 'sleep', '3']);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(treeOf(sha)).toEqual(['base', 'first']);
    expect(said()).toContain(`another review is fetching ${REPO}, so this one waits for it`);
    holds.kill();
  });

  it('is not begun without flock', () => {
    const sha = commit('first');
    process.env.PATH = folder;
    expect(() => keptCopy(REPO, pr(sha))).toThrow('and flock (util-linux');
    expect(clones()).toBe(0);
  });

  it('is not disturbed by the git settings of whoever calls it', () => {
    process.env.GIT_DIR = join(folder, 'elsewhere');
    process.env.GIT_WORK_TREE = folder;
    const code = out();
    const sha = execFileSync(realGit, ['-C', repo, 'rev-parse', 'main'], { encoding: 'utf8', env: { PATH: process.env.PATH } }).trim();
    expect(() => keptCopy(REPO, pr(sha)).putTree(code)).toThrow('nothing that main does not have');
    expect(existsSync(process.env.GIT_DIR)).toBe(false);
  });

  it('serves two reviews at once, which do not disturb each other', async () => {
    const first = commit('first');
    const second = commit('second');
    const one = (sha) =>
      new Promise((resolve, reject) => {
        const code = out();
        const script = `const { keptCopy } = await import(${JSON.stringify(KEPT)}); keptCopy(${JSON.stringify(REPO)}, ${JSON.stringify(pr(sha))}).putTree(${JSON.stringify(code)});`;
        const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] });
        let told = '';
        child.stderr.on('data', (chunk) => (told += chunk));
        child.on('close', (status) => (status === 0 ? resolve(readdirSync(code).filter((name) => name !== '.git').sort()) : reject(new Error(told))));
      });
    const all = [first, second, first, second];
    const want = all.map((sha) => (sha === first ? ['base', 'first'] : ['base', 'first', 'second']));
    expect(await Promise.all(all.map(one))).toEqual(want);
    expect(await Promise.all(all.map(one))).toEqual(want);
  }, 60_000);
});

describe('the files of one step', () => {
  it('are left as they are for the next step of the same commit, and written anew when anything is different', () => {
    const sha = commit('first');
    const code = out();
    treeOf(sha, code);
    const written = statSync(join(code, 'first')).ino;
    treeOf(sha, code);
    expect(statSync(join(code, 'first')).ino).toBe(written);
    writeFileSync(join(code, 'extra'), 'left over');
    writeFileSync(join(code, 'first'), 'changed');
    expect(treeOf(sha, code)).toEqual(['base', 'first']);
    expect(readFileSync(join(code, 'first'), 'utf8')).toBe('first\n');
    expect(treeOf(commit('second'), code)).toEqual(['base', 'first', 'second']);
  });

  it('can be taken away without telling the kept copy', () => {
    const sha = commit('first');
    for (let time = 0; time < 2; time++) {
      const code = out();
      treeOf(sha, code);
      rmSync(code, { recursive: true });
    }
    expect(treeOf(sha)).toEqual(['base', 'first']);
  });
});

describe('a git that is too slow', () => {
  it('is tried once more, says so, and keeps what is there already', () => {
    treeOf(commit('first'));
    process.env.GIT_LIMIT_MS = '4000';
    next('fetch-slow', 1);
    expect(treeOf(commit('second'))).toEqual(['base', 'first', 'second']);
    expect(said()).toContain('git fetch was not done after 4s and was stopped, so it is tried once more');
    expect(clones()).toBe(1);
  }, 60_000);

  it('is not tried for ever, and the copy is not blamed for it', () => {
    treeOf(commit('first'));
    process.env.GIT_LIMIT_MS = '1500';
    next('fetch-slow', 9);
    const sha = commit('second');
    expect(() => keptCopy(REPO, pr(sha))).toThrow('was not done after 1.5s and was stopped');
    expect(linesIn('fetch-slow')).toBe(7);
    expect(clones()).toBe(1);
  }, 60_000);

  it('may be the one that makes the copy, and nothing of the first try goes on', () => {
    process.env.GIT_LIMIT_MS = '4000';
    next('clone-slow', 1);
    expect(treeOf(commit('first'))).toEqual(['base', 'first']);
    expect(said()).toContain(`the copy of ${REPO} was not done after 4s and was stopped, so it is tried once more`);
    expect(clones()).toBe(2);
    expect(execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' })).not.toMatch(/^sleep 77$/m);
    expect(readdirSync(join(placeOf(REPO), '..')).sort()).toEqual(['repo.git', 'repo.git.lock']);
  }, 60_000);
});
