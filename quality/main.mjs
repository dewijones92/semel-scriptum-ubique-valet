import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  descriptionProblems,
  linkProblems,
  secretProblems,
  sizeProblems,
  titleProblems,
  writtenText,
} from './checks.mjs';

const TEMPLATE = '.github/PULL_REQUEST_TEMPLATE.md';
const SETTINGS = '.github/pr-quality.json';
const policy = JSON.parse(readFileSync(new URL('../policy.json', import.meta.url), 'utf8'));

function readIfThere(path, fallback) {
  return existsSync(path) ? readFileSync(path, 'utf8') : fallback;
}

function yamlProblems(paths) {
  return paths.flatMap((path) => {
    try {
      execFileSync('yq', ['.', path], { stdio: ['ignore', 'ignore', 'pipe'] });
      return [];
    } catch (error) {
      return [`${path} is not valid YAML: ${String(error.stderr ?? error.message).trim().slice(0, 200)}`];
    }
  });
}

function checkPullRequest() {
  const title = process.env['PR_TITLE'] ?? '';
  const body = process.env['PR_BODY'] ?? '';
  const author = process.env['PR_AUTHOR'] ?? '';
  const template = readIfThere(TEMPLATE, '');
  const bot = policy.exemptBots.includes(author);
  console.info(
    `dewidebug pr-quality: title="${title.trim()}" author=${author} written=${String(writtenText(body, template).length)} characters, title and description checked=${String(!bot)}`,
  );
  return bot ? [] : [...titleProblems(title), ...descriptionProblems(body, template)];
}

function checkFiles() {
  const listed = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const paths = listed.split('\0').filter((path) => path && statSync(path, { throwIfNoEntry: false })?.isFile());
  const { bigOnPurpose = {} } = JSON.parse(readIfThere(SETTINGS, '{}'));
  const yaml = paths.filter((path) => /\.ya?ml$/.test(path));
  const markdown = paths.filter((path) => path.endsWith('.md'));
  console.info(
    `dewidebug pr-quality: ${String(paths.length)} tracked files, ${String(yaml.length)} YAML, ${String(markdown.length)} markdown, big on purpose: ${Object.keys(bigOnPurpose).join(', ') || 'none'}`,
  );
  return [
    ...sizeProblems(Object.fromEntries(paths.map((path) => [path, statSync(path).size])), bigOnPurpose),
    ...secretProblems(paths),
    ...yamlProblems(yaml),
    ...markdown.flatMap((path) => linkProblems(path, readFileSync(path, 'utf8'), existsSync)),
  ];
}

const checks = { pr: checkPullRequest, files: checkFiles };
const check = checks[process.argv[2]];
if (!check) {
  console.error('usage: node main.mjs pr|files');
  process.exit(2);
}
const problems = check();
for (const problem of problems) console.error(`::error::👎 ${problem}`);
console.info(problems.length > 0 ? `👎 ${String(problems.length)} problem(s)` : '👍 No problems');
process.exit(problems.length > 0 ? 1 : 0);
