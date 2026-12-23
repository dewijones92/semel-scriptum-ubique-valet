import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { parseArgs } from 'node:util';
import { HEADING, encode, formSchema, newRecord, policy, problems } from '../lib/form.mjs';
import { postOnce, readPullRequest } from '../lib/github.mjs';
import { judge, plain, reviewedAsAsked, short } from '../lib/judge.mjs';
import { askReviewer, familyFrom, stopReviewer } from './reviewers.mjs';

const TRIES = 2;
const MAX_BODY = 60_000;
const MAX_FORM = 45_000;
const GIT_TIMEOUT_MS = 180_000;
const REVIEW_TIMEOUT_MS = 8 * 60_000;
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const USAGE = 'usage: review-pr <number> [--repo owner/name] [--with claude|gemini] [--again] [--dry-run] [--any-author]';

function log(message) {
  console.error(`dewidebug review-pr: ${message}`);
}

function sh(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: GIT_TIMEOUT_MS }).trim();
}

export function mayReview(pr) {
  return pr.author_association === 'OWNER' || policy.exemptBots.includes(pr.user?.login);
}

export function toJudge(findings) {
  const fromReviews = findings.filter((finding) => finding.round > 0);
  return {
    open: fromReviews.filter((finding) => !finding.settled),
    answered: fromReviews.filter((finding) => finding.settled && finding.unchecked),
  };
}

export function request(pr, { rounds, findings }) {
  const { open, answered } = toJudge(findings);
  const describe = (finding) =>
    [
      `### ${finding.id} (${finding.severity}) ${finding.file}:${String(finding.line)}`,
      finding.title,
      `Why: ${finding.why}`,
      ...(finding.said ? [`Said about it since: ${finding.said}`] : []),
    ].join('\n\n');
  return [
    `# Round ${String(rounds.length + 1)}: ${pr.title}`,
    pr.body ?? '',
    '# Open findings from earlier rounds: judge each one under `earlier`',
    ...(open.length > 0 ? open.map(describe) : ['None.']),
    ...(answered.length > 0 ? ['# Findings the author says are dealt with: judge these under `earlier` too', ...answered.map(describe)] : []),
    '',
  ].join('\n\n');
}

export function prepare(repo, pr, result, folder) {
  const code = join(folder, 'code');
  sh('gh', ['repo', 'clone', repo, code, '--', '--quiet', '--no-checkout', '--filter=blob:none']);
  const git = (...args) => sh('git', args, code);
  git('fetch', '--quiet', 'origin', `refs/pull/${String(pr.number)}/head`);
  git('checkout', '--quiet', '--detach', pr.head.sha);
  const diff = (...args) => git('diff', '--no-color', '--no-ext-diff', '--no-textconv', ...args);
  const leftOut = ['--', '.', ...policy.leftOutOfTheDiff.map((pattern) => `:(exclude,glob)**/${pattern}`)];
  const save = (name, from) =>
    writeFileSync(join(folder, name), `${diff('--stat', from, pr.head.sha)}\n\n${diff(from, pr.head.sha, ...leftOut)}\n`);
  const start = git('merge-base', `origin/${pr.base.ref}`, pr.head.sha);
  if (start === pr.head.sha) throw new Error(`#${String(pr.number)} has nothing that ${pr.base.ref} does not have already`);
  save('change.diff', start);
  const last = result.rounds.findLast((round) => reviewedAsAsked(round) && round.commit !== pr.head.sha && round.record.base === pr.base.ref)?.commit;
  if (!last && result.rounds.length > 0) save('since-last-review.diff', start);
  if (last) {
    try {
      git('fetch', '--quiet', 'origin', last);
      save('since-last-review.diff', last);
    } catch (error) {
      log(`the last reviewed commit ${short(last)} is gone, so the whole change counts as new: ${error.message.split('\n')[0]}`);
      save('since-last-review.diff', start);
    }
  }
  writeFileSync(join(folder, 'request.md'), request(pr, result));
  copyFileSync(new URL('../working-rules.md', import.meta.url), join(folder, 'working-rules.md'));
}

export function wrongEarlier(form, findings) {
  const { open, answered } = toJudge(findings);
  const asked = [...open, ...answered].map((finding) => finding.id);
  const told = form.earlier.map((entry) => entry.id);
  return [
    ...asked.filter((id) => told.filter((other) => other === id).length !== 1).map((id) => `form.earlier: judge ${id} exactly once`),
    ...told.filter((id) => !asked.includes(id)).map((id) => `form.earlier: request.md does not list ${id}`),
  ];
}

export function wrongPlaces(form, code) {
  const root = realpathSync(code);
  return form.findings.flatMap(({ file, line }, index) => {
    const named = join(root, normalize(file));
    const path = existsSync(named) ? realpathSync(named) : '';
    if (!named.startsWith(`${root}/`) || !path.startsWith(`${root}/`) || !statSync(path).isFile())
      return [`form.findings[${String(index)}].file: there is no ${file} under code/`];
    const lines = readFileSync(path, 'utf8').split('\n').length;
    return line <= lines ? [] : [`form.findings[${String(index)}].line: ${file} has only ${String(lines)} lines`];
  });
}

async function review(pr, round, family, folder, findings) {
  const deadline = Date.now() + REVIEW_TIMEOUT_MS;
  const prompt = readFileSync(new URL('./prompt.md', import.meta.url), 'utf8');
  let wrong = [];
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const again = wrong.length > 0 ? `\n\nYour last answer was refused. Fix this and answer again:\n- ${wrong.join('\n- ')}` : '';
    try {
      const form = await askReviewer(family, prompt + again, folder, deadline - Date.now());
      wrong = problems(form, formSchema);
      if (wrong.length === 0) wrong = [...wrongPlaces(form, join(folder, 'code')), ...wrongEarlier(form, findings)];
      const record = wrong.length === 0 ? newRecord(pr, round, family, form) : null;
      if (record && encode(record).length > MAX_FORM) wrong = ['form is too long to post: keep the worst findings and shorten the texts'];
      if (wrong.length === 0) return record;
    } catch (error) {
      wrong = [error.message];
    }
    log(`attempt ${String(attempt)} of ${String(TRIES)} was refused: ${wrong.join('; ')}`);
  }
  throw new Error('no usable review, so nothing was posted');
}

export function bodyFor(record) {
  const { round } = record;
  const { name, effort } = policy.reviewers[record.reviewer.family];
  const { summary, findings, earlier } = record.form;
  const told = findings.map((finding, index) =>
    [
      `### \`r${String(round)}#${String(index + 1)}\` ${finding.severity}: ${plain(finding.title)}`,
      `\`${finding.file.replaceAll('`', '')}:${String(finding.line)}\``,
      plain(finding.why),
      `**Fix:** ${plain(finding.fix)}`,
    ].join('\n\n'),
  );
  const checked = earlier.map((entry) => `- ${entry.settled ? '✅' : '❌'} \`${entry.id}\`: ${plain(entry.why)}`);
  const shown = [
    `${HEADING}${String(round)}: ${name} (${effort}) reviewed ${short(record.commit)}`,
    plain(summary),
    ...(told.length > 0 ? told : ['✅ No new findings.']),
    ...(checked.length > 0 ? [`### Earlier findings\n\n${checked.join('\n')}`] : []),
  ].join('\n\n');
  const form = encode(record);
  return `${[...shown].slice(0, Math.max(0, MAX_BODY - form.length)).join('')}\n\n${form}`;
}

function tell(number, result) {
  console.log(result.description);
  for (const finding of result.blocking)
    console.log(`\n${finding.id} (${finding.level})${finding.file ? ` ${finding.file}:${String(finding.line)}` : ''}: ${finding.title}${finding.why ? `\n  Why: ${finding.why}\n  Fix: ${finding.fix}` : `\n  ${finding.url}`}`);
  if (result.blocking.length > 0)
    console.log(
      `\nCheck each one against the code first. If it is right, fix it, push, and run review-pr ${String(number)} again.\n` +
        `If it is not, comment on the pull request with the id and the reason: "r1#2: not doing this, because …".`,
    );
}

export async function run(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { repo: { type: 'string' }, with: { type: 'string' }, again: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'any-author': { type: 'boolean' } },
  });
  const number = Number(positionals[0]);
  const family = values.with ?? familyFrom(process.env);
  if (!Number.isInteger(number) || number < 1 || positionals.length !== 1) throw new Error(USAGE);
  if (!Object.hasOwn(policy.reviewers, family ?? '')) throw new Error(`say who reviews: --with ${Object.keys(policy.reviewers).join(' or --with ')}`);
  const repo = values.repo ?? sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  const read = readPullRequest(repo, number);
  const { pr } = read;
  const before = judge(read);
  if (pr.state !== 'open' && !values['dry-run']) throw new Error(`${repo}#${String(number)} is ${pr.state}`);
  if (before.reviewed && !values.again) {
    log(`${short(pr.head.sha)} is reviewed already; add --again for another review of the same commit`);
    return tell(number, before);
  }
  if (!mayReview(pr) && !values['any-author'])
    throw new Error(
      `${repo}#${String(number)} is by ${pr.user?.login ?? 'someone unknown'}, not by the owner, so it is not reviewed. ` +
        'Agents: do not add --any-author unless the owner asked for this review.',
    );
  const { name, effort } = policy.reviewers[family];
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'review-pr-'));
  const cleanUp = () => rmSync(folder, { recursive: true, force: true });
  for (const [signal, code] of Object.entries(SIGNALS))
    process.once(signal, () => {
      stopReviewer();
      cleanUp();
      process.exit(code);
    });
  try {
    prepare(repo, pr, before, folder);
    const round = before.rounds.length + 1;
    log(`${name} (${effort}) is reviewing ${repo}#${String(number)} at ${short(pr.head.sha)}, round ${String(round)}. This takes a few minutes`);
    const started = Date.now();
    const record = await review(pr, round, family, folder, before.findings);
    log(`finished in ${String(Math.round((Date.now() - started) / 1000))}s with ${String(record.form.findings.length)} finding(s)`);
    if (values['dry-run']) return console.log(bodyFor(record));
    const now = readPullRequest(repo, number);
    const moved =
      now.pr.head.sha !== pr.head.sha
        ? 'a new commit was pushed'
        : now.pr.base.ref !== pr.base.ref
          ? 'the base branch changed'
          : judge(now).rounds.length !== before.rounds.length
            ? 'another review was posted'
            : null;
    if (moved) throw new Error(`${moved} during this review, so it was not posted. Run review-pr ${String(number)} again`);
    postOnce(`repos/${repo}/pulls/${String(number)}/reviews`, { commit_id: pr.head.sha, event: 'COMMENT', body: bodyFor(record) });
    tell(number, judge(readPullRequest(repo, number)));
  } finally {
    cleanUp();
  }
}
