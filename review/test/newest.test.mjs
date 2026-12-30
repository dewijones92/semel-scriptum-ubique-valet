import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { policy } from '../../lib/form.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const STAND_IN = (version) => `
export async function run(args, tool) {
  console.log(JSON.stringify({ version: '${version}', args, tool }));
  if (args[0] === 'fails') throw new Error('it went wrong');
  if (args[0] === 'code') process.exitCode = 3;
  if (args[0] === 'waits') {
    process.once('SIGTERM', () => process.exit(143));
    await new Promise((resolve) => setTimeout(resolve, 20000));
  }
}
`;

let top;
let upstream;
let env;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function release(version) {
  writeFileSync(join(upstream, 'review/review.mjs'), STAND_IN(version));
  git(upstream, 'add', '.');
  git(upstream, 'commit', '--quiet', '-m', version);
  return git(upstream, 'rev-parse', 'HEAD');
}

function clone(name) {
  git(top, 'clone', '--quiet', upstream, name);
  return join(top, name);
}

function start(home, ...args) {
  const child = spawn(process.execPath, [join(home, 'review/main.mjs'), ...args], { cwd: top, env });
  const out = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].on('data', (chunk) => (out[name] += chunk));
  const ended = new Promise((resolve) => child.on('close', (status) => resolve({ status, ...out, said: out.stdout ? JSON.parse(out.stdout) : null })));
  return { child, out, ended };
}

const cached = () => (existsSync(join(top, 'cache')) ? readdirSync(join(top, 'cache/review-pr')) : []);

function everything(folder) {
  return readdirSync(folder, { recursive: true }).map((name) => {
    const { mtimeMs, size } = statSync(join(folder, name));
    return [name, mtimeMs, size];
  });
}

beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), 'newest-')));
  upstream = join(top, 'upstream');
  mkdirSync(join(upstream, 'review'), { recursive: true });
  for (const path of ['policy.json', 'lib', 'review/main.mjs', 'review/newest.mjs', 'review/git.mjs', 'review/log.mjs']) cpSync(join(root, path), join(upstream, path), { recursive: true });
  git(upstream, 'init', '--quiet', '-b', policy.tool.branch);
  writeFileSync(join(top, 'gitconfig'), `[url "file://${upstream}"]\n\tinsteadOf = https://github.com/${policy.tool.repo}\n`);
  env = { PATH: process.env.PATH, HOME: top, XDG_CACHE_HOME: join(top, 'cache'), GIT_CONFIG_GLOBAL: join(top, 'gitconfig') };
});

describe('review-pr runs the newest version of itself', () => {
  it('from any old copy, with the same arguments, and leaves that copy alone', async () => {
    release('one');
    const old = clone('old');
    const newest = release('two');
    const before = everything(old);
    const { status, said } = await start(old, '12', '--with', 'claude').ended;
    expect(said).toEqual({ version: 'two', args: ['12', '--with', 'claude'], tool: newest });
    expect(status).toBe(0);
    expect(everything(old)).toEqual(before);
    expect(cached()).toEqual([newest]);
  });

  it('in place when it is the newest already', async () => {
    const newest = release('one');
    const copy = clone('copy');
    const before = everything(copy);
    expect((await start(copy, '12').ended).said).toEqual({ version: 'one', args: ['12'], tool: newest });
    expect(everything(copy)).toEqual(before);
    expect(cached()).toEqual([]);
  });

  it('and not a copy with a local change, which stays as it is', async () => {
    release('one');
    const changed = clone('changed');
    appendFileSync(join(changed, 'review/review.mjs'), '\nconsole.log("changed");\n');
    expect((await start(changed, '12').ended).said.version).toBe('one');
    expect(readFileSync(join(changed, 'review/review.mjs'), 'utf8')).toContain('changed');
  });

  it('and stops when it cannot find out which one that is', async () => {
    release('one');
    const copy = clone('copy');
    writeFileSync(join(top, 'gitconfig'), `[url "file://${top}/gone"]\n\tinsteadOf = https://github.com/${policy.tool.repo}\n`);
    const { status, stdout, stderr } = await start(copy, '12').ended;
    expect(status).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('nothing was reviewed');
  });

  it('and stops when its own copy in the cache was changed', async () => {
    release('one');
    const old = clone('old');
    const newest = release('two');
    await start(old, '12').ended;
    appendFileSync(join(top, 'cache/review-pr', newest, 'policy.json'), ' ');
    const { status, stdout, stderr } = await start(old, '12').ended;
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
    expect(stderr).toContain(join('cache/review-pr', newest));
  });

  it('several at once, which end up with one copy', async () => {
    release('one');
    const old = clone('old');
    const newest = release('two');
    const all = await Promise.all(Array.from({ length: 5 }, () => start(old, '12').ended));
    for (const { status, said } of all) expect({ status, version: said.version }).toEqual({ status: 0, version: 'two' });
    expect(cached()).toEqual([newest]);
  });

  it('and passes on how it ended', async () => {
    release('one');
    const old = clone('old');
    release('two');
    expect((await start(old, 'code').ended).status).toBe(3);
    const failed = await start(old, 'fails').ended;
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('❌ it went wrong');
    const waiting = start(old, 'waits');
    while (!waiting.out.stdout) await new Promise((resolve) => setTimeout(resolve, 20));
    waiting.child.kill('SIGTERM');
    expect((await waiting.ended).status).toBe(143);
  });

  it('unless a developer asks for the local copy, which then has no version', async () => {
    release('one');
    const old = clone('old');
    release('two');
    expect((await start(old, '12', '--local', '--dry-run').ended).said).toEqual({ version: 'one', args: ['12', '--dry-run'], tool: null });
  });
});
