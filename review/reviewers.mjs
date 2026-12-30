import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { policy } from '../lib/form.mjs';
import { log } from './log.mjs';

const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const NEVER = ['command(*)', 'write_file(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)'];

export function everythingBeside(folder) {
  const parent = dirname(folder);
  if (parent === folder) return [];
  return [
    ...everythingBeside(parent),
    ...readdirSync(parent)
      .filter((name) => name !== basename(folder))
      .map((name) => join(parent, name)),
  ];
}

function denyRules(folder) {
  const file = join(folder, 'antigravity-settings.json');
  const deny = [...NEVER, ...everythingBeside(folder).map((path) => `read_file(${path})`)];
  writeFileSync(file, JSON.stringify({ permissions: { deny } }));
  return file;
}

const READS = [
  ...['--tools', 'Read,Grep,Glob,WebSearch,WebFetch'],
  ...['--allowedTools', 'WebSearch,WebFetch'],
];
const ONLY_WRITES = ['--tools', '', '--system-prompt', 'You write one short text for people, from what you are given, and answer at once with the form.'];

const REVIEWERS = {
  claude: {
    command: 'claude',
    args: ({ model, effort }, { schema, withoutTools }) => [
      ...['--print', '--restricted', '--strict-mcp-config', '--no-session-persistence', ...(withoutTools ? ONLY_WRITES : READS)],
      ...['--model', model, '--effort', effort, '--output-format', 'json', '--json-schema', schema],
    ],
    forget: () => undefined,
  },
  gemini: {
    command: 'agy',
    args: ({ model, effort }, { schema, folder, prompt }) => [
      ...['--mode', 'plan', '--model', `${model}-${effort}`, '--output-format', 'json', '--json-schema', schema],
      ...['--settings', denyRules(folder), '--print', prompt],
    ],
    forget: ({ conversation_id: id }) => id && spawnSync('agy', ['conversations', 'clean', '--yes', id], { timeout: 30_000 }),
  },
};

const running = new Set();

function stop({ pid }) {
  if (!pid) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

export function stopReviewers() {
  running.forEach(stop);
}

export function whenStopped(tidyUp) {
  const onSignal = (signal) => {
    stopReviewers();
    tidyUp();
    process.exit(SIGNALS[signal]);
  };
  for (const signal of Object.keys(SIGNALS)) process.once(signal, onSignal);
  return () => {
    for (const signal of Object.keys(SIGNALS)) process.off(signal, onSignal);
  };
}

export function familyFrom(env) {
  if (env['ANTIGRAVITY_AGENT']) return 'gemini';
  if (env['CLAUDECODE']) return 'claude';
  return null;
}

export function answerFrom(output) {
  const start = output.indexOf('{"');
  if (start < 0) throw new Error(`the reviewer gave no answer: ${output.trim().slice(0, 300)}`);
  return JSON.parse(output.slice(start));
}

export function formFrom(answer) {
  if (answer.is_error) throw new Error(`the reviewer stopped: ${String(answer.result).slice(0, 300)}`);
  if (!answer.structured_output) throw new Error('the reviewer did not fill in the form');
  return answer.structured_output;
}

export class TooLate extends Error {}

export function usageOf({ num_turns: turns = 0, usage = {} }) {
  const { input_tokens: fresh = 0, cache_creation_input_tokens: kept = 0, cache_read_input_tokens: again = 0, output_tokens: out = 0 } = usage;
  return { turns, read: fresh + kept + again, again, out };
}

export function costOf(answer, ms) {
  const { turns, read, again, out } = usageOf(answer);
  return [
    ...(turns ? [`${String(turns)} turn${turns === 1 ? '' : 's'}`] : []),
    ...(read + out > 0 ? [`${String(read)} tokens in (${String(again)} of them from the cache)`, `${String(out)} tokens out`] : []),
    `${String(Math.round(ms / 1000))}s`,
  ].join(', ');
}

function outputOf(command, args, { cwd, input, timeout }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    running.add(child);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      stop(child);
    }, timeout);
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => {
      clearTimeout(timer);
      running.delete(child);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      running.delete(child);
      const said = Buffer.concat(out).toString('utf8');
      if (late) reject(new TooLate(`${command} took too long and was stopped`));
      else if (code !== 0 && !said.includes('{"'))
        reject(new Error(`${command} failed (${String(code)}): ${(Buffer.concat(err).toString('utf8') || said).trim().slice(0, 300)}`));
      else resolve(said);
    });
    child.stdin.end(input);
  });
}

export async function askReviewer(family, { prompt, schema, folder, timeout, effort, withoutTools = false, heard = () => undefined }) {
  if (timeout <= 0) throw new TooLate('there is no time left');
  const { command, args, forget } = REVIEWERS[family];
  const input = family === 'gemini' ? '' : prompt;
  const asked = args({ ...policy.reviewers[family], ...(effort && { effort }) }, { schema: JSON.stringify(schema), folder, prompt, withoutTools });
  const started = Date.now();
  const answer = answerFrom(await outputOf(command, asked, { cwd: folder, input, timeout }));
  const ms = Date.now() - started;
  log(`${command} took ${costOf(answer, ms)}`);
  heard({ ...usageOf(answer), ms });
  forget(answer);
  return formFrom(answer);
}
