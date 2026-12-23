import { appendFileSync, readFileSync } from 'node:fs';
import { ApiFailed, get, postUntilItWorks, readPullRequest, sharingHead } from '../lib/github.mjs';
import { judge, report, short } from '../lib/judge.mjs';

const { env } = process;
const MAX_DESCRIPTION = 140;
const TRIES = 3;

function log(message) {
  console.info(`dewidebug ai-review: ${message}`);
}

function askedFor(event) {
  const number = env['PR_NUMBER'] || event.pull_request?.number || (event.issue?.pull_request && event.issue.number);
  if (!/^[1-9][0-9]*$/.test(String(number))) throw new Error(`no pull request number in this ${env['GITHUB_EVENT_NAME']} event`);
  return Number(number);
}

function withoutEmojisGitHubRefuses(text) {
  return text.replace(/[\u{10000}-\u{10FFFF}]\uFE0F? ?/gu, '');
}

function setStatus(repo, head, state, description) {
  postUntilItWorks(`repos/${repo}/statuses/${head}`, {
    state,
    context: env['COMMIT_STATUS_CONTEXT'],
    description: [...withoutEmojisGitHubRefuses(description)].slice(0, MAX_DESCRIPTION).join(''),
    target_url: `${env['GITHUB_SERVER_URL'] ?? 'https://github.com'}/${repo}/actions/runs/${env['GITHUB_RUN_ID'] ?? ''}`,
  });
  log(`${short(head)} is ${state}: ${description}`);
}

function couldNotJudge(repo, sha, { status }) {
  setStatus(repo, sha, 'error', status ?? `❌ Could not judge ${short(sha)}. Run this again: see Details`);
}

function firstRead(repo, number, headInEvent) {
  try {
    return get(`repos/${repo}/pulls/${String(number)}`);
  } catch (error) {
    if (headInEvent?.repo?.full_name === repo) couldNotJudge(repo, headInEvent.sha, error);
    throw error;
  }
}

function settledRead(repo, number) {
  const seen = ({ head, base, state, body }, onHead, evidence) =>
    JSON.stringify([head.sha, base.ref, state, evidence && body, onHead.map((other) => [other.number, other.state, other.head.sha]).sort()]);
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const read = readPullRequest(repo, number);
    const result = judge(read);
    const now = get(`repos/${repo}/pulls/${String(number)}`);
    if (seen(read.pr, read.onHead, read.evidence) === seen(now, sharingHead(repo, now.head.sha), read.evidence)) return { read, result };
    log(`#${String(number)} changed while it was judged, attempt ${String(attempt)} of ${String(TRIES)}`);
  }
  throw new Error('it kept changing while it was judged');
}

function main() {
  const repo = env['GITHUB_REPOSITORY'];
  const event = JSON.parse(readFileSync(env['GITHUB_EVENT_PATH'], 'utf8'));
  const number = askedFor(event);
  const { state, head } = firstRead(repo, number, event.pull_request?.head);
  if (state !== 'open') return log(`#${String(number)} is ${state}, so it gets no status`);
  if (head.repo?.full_name !== repo) return log(`#${String(number)} comes from a fork, whose token cannot set a status`);
  try {
    const { read, result } = settledRead(repo, number);
    for (const finding of result.findings)
      log(`${finding.id} ${finding.level} settled=${String(finding.settled)} blocks=${String(result.blocking.includes(finding))}`);
    if (env['GITHUB_STEP_SUMMARY']) appendFileSync(env['GITHUB_STEP_SUMMARY'], report(read.pr, result));
    setStatus(repo, read.pr.head.sha, result.state, result.description);
  } catch (error) {
    log(`#${String(number)} could not be judged: ${error.message}`);
    couldNotJudge(repo, head.sha, error);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  if (!(error instanceof ApiFailed)) throw error;
  log(error.message);
  process.exitCode = 1;
}
