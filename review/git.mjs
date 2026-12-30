import { execFileSync } from 'node:child_process';
import { log } from './log.mjs';

const LIMIT_MS = 10 * 60_000;

export const gitLimit = () => Number(process.env['GIT_LIMIT_MS'] ?? LIMIT_MS);

export function sh(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: gitLimit() }).trim();
}

export const wasLate = (error) => error.code === 'ETIMEDOUT';

export function reasonOf(error) {
  return (String(error.stderr ?? '').trim() || error.message).split('\n')[0];
}

export function onceMoreWhenLate(what, work) {
  try {
    return work();
  } catch (error) {
    if (!wasLate(error)) throw error;
    log(`${what} was not done after ${String(gitLimit() / 1000)}s and was stopped, so it is tried once more`);
    return work();
  }
}
