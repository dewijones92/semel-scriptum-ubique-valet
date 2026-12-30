import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { placeOf, tidy, withCopy } from '../kept.mjs';

const REPO = 'owner/repo';
const KEPT = new URL('../kept.mjs', import.meta.url).href;
const restoreEnvironment = rememberEnvironment();
const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

const FAKE_GIT = `#!/bin/sh
for name in fetch clone fsck; do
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

const copyOf = (one) => withCopy(REPO, one, (copy) => copy);

function treeOf(sha, code = out()) {
  withCopy(REPO, pr(sha), ({ putTree }) => putTree(code));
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
    const { start } = copyOf(pr(first));
    git('switch', '--quiet', 'main');
    const later = commit('later');
    git('switch', '--quiet', 'work');
    git('merge', '--quiet', '-m', 'merge', 'main');
    const merged = git('rev-parse', 'HEAD');
    git('switch', '--quiet', 'main');
    const after = copyOf(pr(merged));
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
    expect(() => copyOf(pr('c'.repeat(40)))).toThrow();
    expect(() => copyOf(pr(git('rev-parse', 'main')))).toThrow('nothing that main does not have');
    expect(clones()).toBe(1);
  });

  it('is asked once more, and not made anew, when the line dropped', () => {
    treeOf(commit('first'));
    next('fetch-fails', 1);
    expect(treeOf(commit('second'))).toEqual(['base', 'first', 'second']);
    expect(said()).toContain(`git failed for ${REPO}, so it is tried once more: the line dropped`);
    next('fetch-fails', 9);
    expect(linesIn('fsck')).toBe(0);
    expect(() => copyOf(pr(git('rev-parse', 'HEAD')))).toThrow('the line dropped');
    expect(said().split('\n').slice(-2)).toEqual([expect.stringContaining('so it is tried once more: the line dropped'), expect.stringContaining('so it looks whether the kept copy is damaged')]);
    expect([linesIn('fsck'), clones()]).toEqual([1, 1]);
  });

  it('gets back all that is lost from it, by a fetch or anew', () => {
    const sha = commit('first');
    treeOf(sha);
    rmSync(join(placeOf(REPO), 'objects'), { recursive: true });
    mkdirSync(join(placeOf(REPO), 'objects'));
    expect(treeOf(sha)).toEqual(['base', 'first']);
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
    expect(said()).toContain(`another review is at work in ${placeOf(REPO)}, so this one waits for it`);
    holds.kill();
  });

  it('is made anew when the contents of a file in it are damaged, which only the next step finds', () => {
    const sha = commit('first');
    const code = out();
    treeOf(sha, code);
    const blob = git('rev-parse', `${sha}:first`);
    const kept = placeOf(REPO);
    const packs = join(kept, 'objects/pack');
    const contents = readdirSync(packs).filter((name) => name.endsWith('.pack')).map((name) => readFileSync(join(packs, name)));
    rmSync(packs, { recursive: true, force: true });
    for (const input of contents) execFileSync(realGit, ['--git-dir', kept, 'unpack-objects', '-q'], { input });
    const loose = join(kept, 'objects', blob.slice(0, 2), blob.slice(2));
    rmSync(loose, { force: true });
    writeFileSync(loose, '');
    expect(treeOf(sha)).toEqual(['base', 'first']);
    expect(said()).toContain(`the kept copy of ${REPO} is damaged, so it is made anew`);
    expect(clones()).toBe(2);
  });

  it('is tidied when much has piled up, and not before', () => {
    tidy(REPO);
    treeOf(commit('first'));
    const kept = placeOf(REPO);
    const set = (name, value) => execFileSync(realGit, ['--git-dir', kept, 'config', name, value]);
    const packs = () => readdirSync(join(kept, 'objects/pack')).filter((name) => name.endsWith('.pack')).length;
    set('fetch.unpackLimit', '1');
    for (const name of ['second', 'third']) treeOf(commit(name));
    const many = packs();
    expect(many).toBeGreaterThan(1);
    tidy(REPO);
    expect(packs()).toBe(many);
    set('gc.autoPackLimit', '1');
    tidy(REPO);
    expect(packs()).toBeLessThan(many);
    expect(treeOf(commit('fourth'))).toEqual(['base', 'first', 'fourth', 'second', 'third']);
    expect(clones()).toBe(1);
  }, 30_000);

  it('is not tidied while another one is at work, and nobody waits for that', async () => {
    treeOf(commit('first'));
    const holds = spawn('flock', [`${placeOf(REPO)}.lock`, 'sleep', '20']);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const began = Date.now();
    tidy(REPO);
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(said()).toContain('so it is tidied another time');
    holds.kill();
  }, 30_000);

  it('clears what was left behind when it is tidied, too', () => {
    treeOf(commit('first'));
    const left = join(placeOf(REPO), '..', 'new-old');
    mkdirSync(left);
    const yesterday = Date.now() / 1000 - 86_400;
    utimesSync(left, yesterday, yesterday);
    tidy(REPO);
    expect(existsSync(left)).toBe(false);
  });

  it('is not begun without flock', () => {
    const sha = commit('first');
    process.env.PATH = folder;
    expect(() => copyOf(pr(sha))).toThrow('and flock (util-linux');
    expect(clones()).toBe(0);
  });

  it('is not disturbed by the git settings of whoever calls it', () => {
    const sha = commit('first');
    process.env.GIT_DIR = join(folder, 'elsewhere');
    process.env.GIT_WORK_TREE = folder;
    expect(treeOf(sha)).toEqual(['base', 'first']);
    expect(existsSync(process.env.GIT_DIR)).toBe(false);
  });

  it('serves two reviews at once, which do not disturb each other', async () => {
    const first = commit('first');
    const second = commit('second');
    const one = (sha) =>
      new Promise((resolve, reject) => {
        const code = out();
        const script = `const { withCopy } = await import(${JSON.stringify(KEPT)}); withCopy(${JSON.stringify(REPO)}, ${JSON.stringify(pr(sha))}, ({ putTree }) => putTree(${JSON.stringify(code)}));`;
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
    expect(() => copyOf(pr(sha))).toThrow('was not done after 1.5s and was stopped');
    expect(linesIn('fetch-slow')).toBe(7);
    expect(clones()).toBe(1);
  }, 60_000);

  it('is not called damaged when it takes too long to look', () => {
    treeOf(commit('first'));
    process.env.GIT_LIMIT_MS = '3000';
    next('fetch-fails', 9);
    next('fsck-slow', 9);
    const sha = commit('second');
    expect(() => copyOf(pr(sha))).toThrow('the line dropped');
    expect(said()).toContain('that is not known, because git was not done after 3s');
    expect([linesIn('fsck'), clones()]).toEqual([1, 1]);
  }, 60_000);

  it('ends when somebody presses Ctrl-C, and so does all that it started', async () => {
    treeOf(commit('first'));
    next('fetch-slow', 9);
    const script = `const { withCopy } = await import(${JSON.stringify(KEPT)}); process.on('SIGINT', () => undefined); withCopy(${JSON.stringify(REPO)}, ${JSON.stringify(pr(commit('second')))}, () => undefined);`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    let told = '';
    child.stderr.on('data', (chunk) => (told += chunk));
    const ended = new Promise((resolve) => child.on('close', resolve));
    await vi.waitFor(() => expect(linesIn('fetch')).toBeGreaterThan(1), { timeout: 20_000, interval: 100 });
    process.kill(-child.pid, 'SIGINT');
    const status = await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 20_000, 'it goes on'))]);
    expect({ status, told }).toMatchObject({ status: 1 });
    expect(told).toContain('flock was stopped');
    expect(linesIn('fetch')).toBe(2);
    expect(execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' })).not.toMatch(/^sleep 77$/m);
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
