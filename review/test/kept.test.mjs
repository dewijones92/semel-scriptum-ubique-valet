import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { keptCopy, placeOf } from '../kept.mjs';

const REPO = 'owner/repo';
const KEPT = new URL('../kept.mjs', import.meta.url).href;
const restoreEnvironment = rememberEnvironment();
const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

const FAKE_GH = '#!/bin/sh\necho clone >> "$CLONES"\nto="$4"\nshift 5\nexec git clone "$@" "$FAKE_REPO" "$to"\n';
const FAKE_GIT = `#!/bin/sh
case " $* " in
  *" fetch "*)
    if [ -n "$SLOW" ] && [ -s "$SLOW" ]; then
      sed -i 1d "$SLOW"
      exec sleep 30
    fi ;;
esac
exec '${realGit}' "$@"
`;

let folder;
let repo;

const git = (...args) => execFileSync(realGit, ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const clones = () => readFileSync(process.env.CLONES, 'utf8').trim().split('\n').length;
const said = () => console.error.mock.calls.flat().join('\n');
const slow = (times) => writeFileSync(process.env.SLOW, 'slow\n'.repeat(times));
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
  for (const [name, text] of [['gh', FAKE_GH], ['git', FAKE_GIT]]) {
    writeFileSync(join(folder, name), text);
    chmodSync(join(folder, name), 0o755);
  }
  Object.assign(process.env, { PATH: `${folder}:${process.env.PATH}`, FAKE_REPO: repo, CLONES: join(folder, 'clones'), SLOW: join(folder, 'slow'), XDG_CACHE_HOME: join(folder, 'cache') });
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
    const next = keptCopy(REPO, pr(merged));
    expect([start, next.start]).toEqual([git('rev-parse', 'main~1'), later]);
    expect(next.git('rev-parse', next.newest)).toBe(later);
    expect(clones()).toBe(1);
  });

  it('may be thrown away or damaged at any time, and is made anew', () => {
    const sha = commit('first');
    treeOf(sha);
    rmSync(placeOf(REPO), { recursive: true });
    expect(treeOf(sha)).toEqual(['base', 'first']);
    rmSync(join(placeOf(REPO), 'HEAD'));
    expect(treeOf(sha)).toEqual(['base', 'first']);
    expect(said()).toContain(`the kept copy of ${REPO} did not do, so it is made anew`);
    expect(clones()).toBe(3);
    expect(readdirSync(join(placeOf(REPO), '..')).sort()).toEqual(['repo.git', 'repo.git.lock']);
  });

  it('gives only the commit that GitHub names, and nothing when it is not to be had', () => {
    treeOf(commit('first'));
    expect(() => keptCopy(REPO, pr('c'.repeat(40)))).toThrow();
    expect(() => keptCopy(REPO, pr(git('rev-parse', 'main')))).toThrow('nothing that main does not have');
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
    slow(1);
    expect(treeOf(commit('second'))).toEqual(['base', 'first', 'second']);
    expect(said()).toContain('git fetch was not done after 4s and was stopped, so it is tried once more');
    expect(clones()).toBe(1);
  }, 60_000);

  it('is not tried for ever, and the copy is not blamed for it', () => {
    treeOf(commit('first'));
    process.env.GIT_LIMIT_MS = '1500';
    slow(9);
    const next = commit('second');
    expect(() => keptCopy(REPO, pr(next))).toThrow('ETIMEDOUT');
    expect(readFileSync(process.env.SLOW, 'utf8')).toBe('slow\n'.repeat(7));
    expect(clones()).toBe(1);
  }, 60_000);
});
