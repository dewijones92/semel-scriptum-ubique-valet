import { execFileSync } from 'node:child_process';
import { log } from './log.mjs';

const LIMIT_MS = 10 * 60_000;

const TIMED_OUT = [124, 137];

const STOPPED = 130;

const STOPS_ON_A_SIGNAL = `
timeout --kill-after=10 "$@" &
child=$!
stopped=
trap 'stopped=yes; kill -s TERM -- "-$child" 2>/dev/null' HUP INT TERM
wait "$child"
status=$?
if [ "$stopped" ]; then
  sleep 1
  kill -s KILL -- "-$child" 2>/dev/null
  exit ${String(STOPPED)}
fi
exit "$status"
`;

const limitInSeconds = () => Number(process.env['GIT_LIMIT_MS'] ?? LIMIT_MS) / 1000;

class Late extends Error {}

export function sh(command, args, cwd, { env: more = {}, seconds = String(limitInSeconds()) } = {}) {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  try {
    return execFileSync('sh', ['-c', STOPS_ON_A_SIGNAL, 'sh', seconds, command, ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...more, GIT_TERMINAL_PROMPT: '0' } }).trim();
  } catch (error) {
    if (TIMED_OUT.includes(error.status) || error.signal === 'SIGKILL') throw new Late(`${command} was not done after ${seconds}s and was stopped`);
    if (error.status === STOPPED) throw new Error(`${command} was stopped`);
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

export function gitIn(folder, { command = 'git', before = [], env } = {}) {
  return (...args) => onceMoreWhenLate(`git ${args.find((arg) => /^[a-z][a-z-]*$/.test(arg))}`, () => sh(command, [...before, ...args], folder, { env }));
}
