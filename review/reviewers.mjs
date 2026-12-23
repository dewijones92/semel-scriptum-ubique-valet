import { spawnSync } from 'node:child_process';
import { formSchema, policy } from '../lib/form.mjs';

const MINUTES = 30;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const schema = JSON.stringify(formSchema);

const COMMANDS = {
  claude: ({ model, effort }) => [
    'claude',
    ['--print', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--tools', 'Read,Grep,Glob'].concat(
      ['--model', model, '--effort', effort, '--output-format', 'json', '--json-schema', schema],
    ),
  ],
  gemini: ({ model, effort }) => [
    'agy',
    ['--mode', 'plan', '--model', `${model}-${effort}`, '--output-format', 'json', '--json-schema', schema, '--print'],
  ],
};

export function familyFrom(env) {
  if (env['ANTIGRAVITY_AGENT']) return 'gemini';
  if (env['CLAUDECODE']) return 'claude';
  return null;
}

export function formFrom(output) {
  const start = output.indexOf('{"');
  if (start < 0) throw new Error(`the reviewer gave no answer: ${output.trim().slice(0, 300)}`);
  const answer = JSON.parse(output.slice(start));
  if (answer.is_error) throw new Error(`the reviewer stopped: ${String(answer.result).slice(0, 300)}`);
  if (!answer.structured_output) throw new Error('the reviewer did not fill in the form');
  return answer.structured_output;
}

export function askReviewer(family, prompt, folder) {
  const [command, args] = COMMANDS[family](policy.reviewers[family]);
  const viaArgument = family === 'gemini';
  const result = spawnSync(command, viaArgument ? [...args, prompt] : args, {
    cwd: folder,
    encoding: 'utf8',
    input: viaArgument ? '' : prompt,
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: MINUTES * 60_000,
    killSignal: 'SIGKILL',
  });
  if (result.error) throw new Error(`${command} did not finish: ${result.error.message}`);
  if (result.status !== 0 && !result.stdout.includes('{"'))
    throw new Error(`${command} failed (${String(result.status)}): ${(result.stderr || result.stdout).trim().slice(0, 300)}`);
  return formFrom(result.stdout);
}
