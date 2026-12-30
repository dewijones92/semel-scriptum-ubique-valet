import { execFileSync } from 'node:child_process';
import { log } from './log.mjs';

const LIMIT_MS = 10 * 60_000;

const TIMED_OUT = [124, 137];

const limitInSeconds = () => Number(process.env['GIT_LIMIT_MS'] ?? LIMIT_MS) / 1000;

class Late extends Error {}

export function sh(command, args, cwd) {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  const seconds = String(limitInSeconds());
  try {
    return execFileSync('timeout', ['--kill-after=10', seconds, command, ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, GIT_TERMINAL_PROMPT: '0' } }).trim();
  } catch (error) {
    if (TIMED_OUT.includes(error.status) || error.signal === 'SIGKILL') throw new Late(`${command} was not done after ${seconds}s and was stopped`);
    throw error;
  }
}

export const wasLate = (error) => error instanceof Late;

export function reasonOf(error) {
  return (String(error.stderr ?? '').trim() || error.message).split('\n')[0];
}

export function onceMoreWhenLate(what, work) {
  try {
    return work();
  } catch (error) {
    if (!wasLate(error)) throw error;
    log(`${what} was not done after ${String(limitInSeconds())}s and was stopped, so it is tried once more`);
    return work();
  }
}

export function gitIn(folder, { command = 'git', before = [] } = {}) {
  return (...args) => onceMoreWhenLate(`git ${args.find((arg) => /^[a-z][a-z-]*$/.test(arg))}`, () => sh(command, [...before, ...args], folder));
}
