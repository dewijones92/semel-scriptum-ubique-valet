import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { withCarried } from '../lib/carried.mjs';
import { labelOf, textOf, wantedFor } from '../lib/evidence.mjs';
import { EVIDENCE_HEADING, HEADING, encode, evidenceSchema, formSchema, newJudgement, newRecord, newRecordOfClaims, newWords, policy, problems, twiceSchema, withoutMarkers, wordsEffort, wordsSchema } from '../lib/form.mjs';
import { ApiFailed, get, postOnce, readPullRequest, remove } from '../lib/github.mjs';
import { endingsIn, inCell, judge, plain, sawTheCode, short } from '../lib/judge.mjs';
import { checkBeside } from '../settings/beside.mjs';
import { tellSettings } from '../settings/command.mjs';
import { reasonOf, sh } from './git.mjs';
import { changeIn, tidy, withCopy, withGitAlone } from './kept.mjs';
import { log } from './log.mjs';
import { materialFor } from './material.mjs';
import { wrongNames } from './names.mjs';
import { newestTool } from './newest.mjs';
import { ciNow, findProof } from './proof.mjs';
import { TooLate, askReviewer, familyFrom, stopReviewers } from './reviewers.mjs';
import { addedLines, bothLooks, withNote, wrongTwice } from './twice.mjs';
import { tidied, wordsBody, wrongWords } from './words.mjs';

const TRIES = 2;
const MAX_BODY = 60_000;
const MAX_FORM = 45_000;
const REVIEW_TIMEOUT_MS = 8 * 60_000;
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const USAGE = 'usage: review-pr <number> [--repo owner/name] [--with claude|gemini] [--wait] [--again | --explain] [--dry-run [--local]] [--any-author]\n   or: review-pr --settings [--repo owner/name | --all]';
const NOT_ON_MAIN = '0'.repeat(40);
const OUTDATED = 'review-pr itself has a newer version now, so its last look does not count.';
const ANOTHER = 'another review was posted';
const NO_FILE = 'None: its job ran again and made none this time.';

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

const ANOTHER_LOOK = [
  '# Another look at the same commit',
  'Nothing changed since the last round, but one look misses faults, and where one serious fault is, there is often another. So ' +
    'look at the whole change again, for what the earlier rounds missed. Begin with the files, states and cases that no finding here is about. ' +
    'Do not report a fault again in other words, and do not call a small one serious to have something to say. An empty list is a good end.',
];

function changedClaims(before, evidence, carried) {
  const now = evidence.text.split('\n');
  const told = ({ line, judged }) => {
    const verdict = judged ? `${judged.proven ? 'was proven' : 'was judged NOT proven'}: ${plain(judged.why)}` : 'was not judged yet';
    return `- ${line}\n  - ${now.includes(line) ? 'Still there.' : 'Gone, or in other words now.'} It ${verdict}`;
  };
  return [
    '# Only the claims changed',
    (carried
      ? 'The change was reviewed in an earlier round. Since then the branch only took in its base branch, as git itself merges it. So look'
      : 'The code of this commit was reviewed in an earlier round, and did not change since. So look') +
      ' only at the claims, and at the earlier findings below.',
    '## The claims before',
    before.length > 0 ? before.map(told).join('\n') : 'None.',
    '## The claims now',
    now.map((line) => `- ${line}${before.some((one) => one.line === line) ? '' : '\n  - New, or in other words than before.'}`).join('\n'),
  ];
}

export function request(pr, { rounds, findings, firstReview, onlyClaims, evidence, carried }) {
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
    ...(onlyClaims ? changedClaims(onlyClaims.before, evidence, carried) : firstReview && !carried ? ANOTHER_LOOK : []),
    '# Open findings from earlier rounds: judge each one under `earlier`',
    ...(open.length > 0 ? open.map(describe) : ['None.']),
    ...(answered.length > 0 ? ['# Findings the author says are dealt with: judge these under `earlier` too', ...answered.map(describe)] : []),
    '',
  ].join('\n\n');
}

function checkOut(repo, pr, folder) {
  return withCopy(repo, pr, ({ fetch, start, putTree }) => {
    const git = putTree(join(folder, 'code'));
    const save = (name, from) => {
      const change = changeIn(git, from, pr.head.sha);
      writeFileSync(join(folder, name), `${change.stat()}\n\n${change.text()}\n`);
    };
    save('change.diff', start);
    return { fetch, save, start };
  });
}

export function prepare(repo, pr, result, folder) {
  const { fetch, save, start } = checkOut(repo, pr, folder);
  const last = result.rounds.findLast((round) => sawTheCode(round) && round.commit !== pr.head.sha && round.record.base === pr.base.ref)?.commit;
  if (!last && result.rounds.length > 0) save('since-last-review.diff', start);
  if (last) {
    try {
      fetch(last);
      save('since-last-review.diff', last);
    } catch (error) {
      log(`the last reviewed commit ${short(last)} is gone, so the whole change counts as new: ${reasonOf(error)}`);
      save('since-last-review.diff', start);
    }
  }
  writeQuestion(pr, result, folder);
}

function prepareClaims(repo, pr, result, folder) {
  checkOut(repo, pr, folder);
  writeQuestion(pr, result, folder);
}

function writeQuestion(pr, result, folder) {
  writeFileSync(join(folder, 'request.md'), request(pr, result));
  if (result.evidence) writeFileSync(join(folder, 'claims.md'), `# What the author says and will prove\n\n${result.evidence.text}\n`);
  copyFileSync(new URL('../working-rules.md', import.meta.url), join(folder, 'working-rules.md'));
}

function prepareEvidence(repo, pr, claims, files, folder) {
  checkOut(repo, pr, folder);
  for (const { path, content } of files) {
    mkdirSync(join(folder, 'evidence', path, '..'), { recursive: true });
    writeFileSync(join(folder, 'evidence', path), content);
  }
  const told = claims.map((claim) => {
    const from = files.filter((file) => file.id === claim.id).map(({ path, job, workflow }) => `- evidence/${path} (job ${job} of the workflow ${inCell(workflow)})`);
    return `## ${claim.id} (${labelOf(claim)})\n\n${claim.text}\n\nFiles:\n\n${from.join('\n') || NO_FILE}`;
  });
  writeFileSync(join(folder, 'claims.md'), `# Claims about: ${pr.title}\n\n${told.join('\n\n')}\n`);
}

function onceEach(entries, asked, where, source) {
  const told = entries.map((entry) => entry.id);
  return [
    ...asked.filter((id) => told.filter((other) => other === id).length !== 1).map((id) => `${where}: judge ${id} exactly once`),
    ...told.filter((id) => !asked.includes(id)).map((id) => `${where}: ${source} does not list ${id}`),
  ];
}

export function wrongEarlier(form, findings) {
  const { open, answered } = toJudge(findings);
  return onceEach(form.earlier, [...open, ...answered].map((finding) => finding.id), 'form.earlier', 'request.md');
}

export function wrongClaims(form, claims, files) {
  const withoutFile = claims.filter(({ id }) => !files.some((file) => file.id === id) && form.claims.some((entry) => entry.id === id && entry.proven));
  return [...onceEach(form.claims, claims.map((claim) => claim.id), 'form.claims', 'claims.md'), ...withoutFile.map(({ id }) => `form.claims: ${id} has no file, so it is not proven`)];
}

function wrongPlacesIn(findings, code, part = '') {
  const root = realpathSync(code);
  return findings.flatMap(({ file, line }, index) => {
    const named = join(root, normalize(file));
    const path = existsSync(named) ? realpathSync(named) : '';
    if (!named.startsWith(`${root}/`) || !path.startsWith(`${root}/`) || !statSync(path).isFile())
      return [`form.findings[${String(index)}]${part}.file: there is no ${file} under code/`];
    const lines = readFileSync(path, 'utf8').split('\n').length;
    return line <= lines ? [] : [`form.findings[${String(index)}]${part}.line: ${file} has only ${String(lines)} lines`];
  });
}

export function wrongPlaces(form, code) {
  return wrongPlacesIn(form.findings, code);
}

export function promptFrom(name) {
  const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
  return read(name).replace(/\{\{([\w-]+\.md)\}\}/g, (_, part) => read(part).trim());
}

export function codeReview({ repo, pr, before, by, folder }) {
  const round = before.rounds.length + 1;
  return {
    kind: 'review',
    what: `the code, round ${String(round)}`,
    prompt: 'prompt.md',
    searchesTwice: !before.rounds.some(sawTheCode),
    schema: formSchema,
    prepare: () => prepare(repo, pr, before, folder),
    wrongIn: (form) => [...wrongPlaces(form, join(folder, 'code')), ...wrongEarlier(form, before.findings)],
    recordOf: (form) => newRecord(pr, round, by, form, before.evidence?.text),
    bodyOf: bodyFor,
    postedIn: (result) => result.rounds.length,
  };
}

export function twiceLook(folder) {
  const read = () => readFileSync(join(folder, 'change.diff'), 'utf8');
  return {
    prompt: 'twice.md',
    schema: twiceSchema,
    adds: () => addedLines(read()),
    wrongIn: (form) => wrongTwice(form, read(), (places, part) => wrongPlacesIn(places, join(folder, 'code'), part)),
    recordOf: (form) => form,
  };
}

function claimsReview(context) {
  const { repo, pr, before, by, folder } = context;
  const round = before.rounds.length + 1;
  return {
    ...codeReview(context),
    searchesTwice: false,
    what: `only the claims, round ${String(round)}, because the code of this commit was reviewed before`,
    prompt: 'claims-only.md',
    prepare: () => prepareClaims(repo, pr, before, folder),
    recordOf: (form) => newRecordOfClaims(pr, round, by, form, before.evidence.text),
  };
}

export function evidenceReview({ repo, pr, before, by, folder, proof: { claims, files } }) {
  return {
    kind: 'evidence',
    what: `the evidence for ${claims.map((claim) => claim.id).join(', ')}`,
    prompt: 'evidence.md',
    schema: evidenceSchema,
    prepare: () => prepareEvidence(repo, pr, claims, files, folder),
    wrongIn: (form) => wrongClaims(form, claims, files),
    recordOf: (form) => newJudgement(pr, by, form, textOf(claims), files),
    bodyOf: (record) => evidenceBody(record, claims, files, before.evidence.verdicts),
    postedIn: (result) => result.evidence?.judgements.length,
  };
}

function plainWords({ repo, pr, before, by }) {
  let material;
  return {
    kind: 'words',
    what: `${pr.merged ? 'it is merged' : 'nothing is left to deal with'}, so it writes the ending in plain words`,
    prompt: 'plain-words.md',
    schema: wordsSchema,
    effort: wordsEffort(by.family),
    withoutTools: true,
    prepare: () => (material = materialFor(repo, pr, before)),
    material: () => material.text,
    wrongIn: (form) => [...wrongWords(form), ...wrongNames(tidied(form), material.names)],
    recordOf: (form) => newWords(pr, by, tidied(form), before.evidence?.text),
    bodyOf: (record) => bodyWith(wordsBody(record, pr.merged, before.carried?.from), encode(record, 'words')),
    postedIn: (result) => result.words.at(-1)?.at,
    showRefused: true,
  };
}

function withMaterial(prompt, material, family, folder) {
  if (!material) return prompt;
  if (family !== 'gemini') return `${prompt}${material}`;
  writeFileSync(join(folder, 'material.md'), material);
  return `${prompt}\n\nThose parts stand in the file \`material.md\`, in the folder where you are. Read that whole file first, and nothing else.`;
}

export async function fillIn(job, family, folder) {
  const limit = Number(process.env['REVIEW_LIMIT_MS'] ?? REVIEW_TIMEOUT_MS);
  const prompt = withMaterial(promptFrom(job.prompt), job.material?.(), family, folder);
  const { effort, withoutTools, heard } = job;
  let deadline = Date.now() + limit;
  let tries = TRIES;
  let wasLate = false;
  let wrong = [];
  let refused = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const again = wrong.length > 0 ? `\n\nYour last answer was refused. Fix this and answer again:\n- ${wrong.join('\n- ')}` : '';
    try {
      const form = await askReviewer(family, { prompt: prompt + again, schema: job.schema, folder, timeout: deadline - Date.now(), effort, withoutTools, heard });
      wrong = problems(form, job.schema);
      if (wrong.length === 0) wrong = job.wrongIn(form);
      const record = wrong.length === 0 ? job.recordOf(form) : null;
      if (record && encode(record, job.kind).length > MAX_FORM) wrong = ['form is too long to post: keep the worst findings and shorten the texts'];
      if (wrong.length === 0) return record;
      refused = `${JSON.stringify(form, null, 2)}\nWhy:\n- ${wrong.join('\n- ')}`;
    } catch (error) {
      if (error instanceof TooLate && !wasLate) {
        wasLate = true;
        tries++;
        deadline = Date.now() + limit;
        log(`attempt ${String(attempt)} was not done after ${String(limit / 1000)}s: ${error.message}. So it is tried once more, with as much time again`);
        continue;
      }
      wrong = [error.message];
    }
    log(`attempt ${String(attempt)} of ${String(tries)} was refused: ${wrong.join('; ')}`);
  }
  if (job.showRefused && refused) console.log(`\nThis was refused, and is not posted:\n${refused}`);
  throw new Error('no usable review, so nothing was posted');
}

async function fillInWithTwice(job, family, folder) {
  const { fromAddedLines } = policy.twice;
  const second = twiceLook(folder);
  const adds = second.adds();
  if (adds < fromAddedLines) {
    log(`it adds ${String(adds)} lines of code, under ${String(fromAddedLines)}, so nobody looks for things that are built twice`);
    return fillIn(job, family, folder);
  }
  log(`it adds ${String(adds)} lines of code, so a second look beside it searches for things that are built twice`);
  const beside = fillIn(second, family, folder).catch((error) => ({ failed: error.message }));
  const record = await fillIn(job, family, folder).catch((error) => {
    stopReviewers();
    throw error;
  });
  const twice = await beside;
  if (twice.failed) {
    log(`the look for things built twice failed, so the review goes without it: ${twice.failed}`);
    return job.recordOf(withNote(record.form, 'The look for things that are built twice failed.'));
  }
  const form = bothLooks(record.form, twice);
  log(`things built twice: ${String(twice.findings.length)} found, ${String(form.findings.length - record.form.findings.length)} of them not in the other look`);
  const both = job.recordOf(withNote(form, twice.findings.length > 0 ? 'A separate search for things that are built twice was done too.' : 'A separate search for things that are built twice found nothing more.'));
  if (encode(both).length <= MAX_FORM) return both;
  log('with those the form is too long to post, so they are left out');
  return record;
}

function bodyWith(shown, form) {
  return `${[...withoutMarkers(shown)].slice(0, Math.max(0, MAX_BODY - form.length)).join('')}\n\n${form}`;
}

function provenBefore(claims, verdicts, commit) {
  const kept = verdicts.filter((verdict) => verdict.settled && !claims.some((claim) => claim.id === verdict.claim.id));
  if (kept.length === 0) return [];
  const rounds = [...new Set(kept.map((verdict) => verdict.judgedIn))].map((round) => {
    const inIt = kept.filter((verdict) => verdict.judgedIn === round);
    return `${String(inIt.length)} in [round ${String(round)}](${inIt.at(-1).url})`;
  });
  const earlier = kept.find((verdict) => verdict.judgedOn !== commit)?.judgedOn;
  return [`✅ Proven before, for ${earlier ? `${short(earlier)}, since which only the base branch was merged in` : 'this same commit'}, and not judged again: ${rounds.join(', ')}.`];
}

export function evidenceBody(record, claims, files, verdicts = []) {
  const { name, effort } = policy.reviewers[record.reviewer.family];
  const rows = claims.map((claim) => {
    const { proven, why } = record.form.claims.find((entry) => entry.id === claim.id);
    const links = files.filter((file) => file.id === claim.id).map((file) => `[${file.name} from ${file.job}](${file.url})`);
    return `| ${proven ? '✅' : '❌'} | \`${claim.id}\` (${inCell(labelOf(claim))}): ${inCell(claim.text)} | ${inCell(why)} ${links.join(', ')} |`;
  });
  const shown = [`${EVIDENCE_HEADING}${name} (${effort}) judged ${short(record.commit)}`, ['| | Claim | What the files from CI show |', '|---|---|---|', ...rows].join('\n'), ...provenBefore(claims, verdicts, record.commit)];
  return bodyWith(shown.join('\n\n'), encode(record, 'evidence'));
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
    `${HEADING}${String(round)}: ${name} (${effort}) ${record.only ? 'looked only at the claims of' : 'reviewed'} ${short(record.commit)}`,
    plain(summary),
    ...(told.length > 0 ? told : ['✅ No new findings.']),
    ...(checked.length > 0 ? [`### Earlier findings\n\n${checked.join('\n')}`] : []),
  ].join('\n\n');
  return bodyWith(shown, encode(record));
}

function tell(number, result) {
  console.log(result.description);
  if (result.carried) console.log(`The gate on GitHub proves that by itself. If the status there says something else, let it look again: gh workflow run ai-review.yml -f pr=${String(number)}`);
  for (const finding of result.blocking)
    console.log(`\n${finding.id} (${finding.level})${finding.file ? ` ${finding.file}:${String(finding.line)}` : ''}: ${finding.title}${finding.why ? `\n  Why: ${finding.why}\n  Fix: ${finding.fix}` : `\n  ${finding.url}`}`);
  const unproven = result.blocking.filter((finding) => finding.level === 'claim');
  if (unproven.length > 0)
    console.log(
      '\nA comment cannot settle a claim that is not proven. Fix the code or the test and push, run its CI job again, or correct the claim in the\n' +
        `description. Then run review-pr ${String(number)} again.`,
    );
  if (result.blocking.length > unproven.length)
    console.log(
      `\nCheck each one against the code first. If it is right, fix it, push, and run review-pr ${String(number)} again.\n` +
        `If it is not, comment on the pull request with the id and the reason: "r1#2: not doing this, because …".`,
    );
}

function toJudgeAgain(verdict, files, replaced) {
  const made = files.filter((file) => file.id === verdict.claim.id);
  if (made.some((file) => !verdict.artifacts.includes(file.artifact))) return true;
  return verdict.artifacts.some((id) => replaced.includes(id));
}

function proofFor(repo, pr, evidence) {
  if (!evidence?.claims.length) return null;
  const { claims, verdicts, unjudged } = evidence;
  const run = `review-pr ${String(pr.number)}`;
  const head = short(pr.head.sha);
  const { files, missing, problems: unread, running, runs, replaced } = findProof(repo, pr.head.sha, claims);
  if (running.length > 0)
    return { running, wait: `⏳ CI is still running (${running.map(({ name, url }) => `${name}: ${url}`).join(', ')}), and every job counts. Run ${run} again when it is done.` };
  if (unread.length > 0 && unjudged.length === 0 && verdicts.every((verdict) => verdict.settled))
    return { wait: `⚠️ Every claim is proven, but not all the files can be read now, so a newer one could be missed:\n- ${unread.join('\n- ')}` };
  if (unread.length > 0) return { wait: `❌ Not all the evidence for ${head} can be read, so nothing is judged. Put this right, then run ${run} again:\n- ${unread.join('\n- ')}` };
  const provenAtTheCarried = (verdict) => verdict.settled && verdict.judgedOn !== pr.head.sha;
  const again = verdicts.filter((verdict) => !provenAtTheCarried(verdict) && toJudgeAgain(verdict, files, replaced)).map((verdict) => verdict.claim);
  const nothingFor = missing.filter((claim) => unjudged.includes(claim));
  const next = claims.filter((claim) => again.includes(claim) || (nothingFor.length === 0 && unjudged.includes(claim)));
  const names = nothingFor.map((claim) => `${claim.id} (${wantedFor(claim)})`).join(', ');
  const wait = names && `❌ ${runs > 0 ? 'CI is done, but there is' : `CI has not run on ${head}, so there is`} nothing for ${names}. Correct the name in the claim, or add what makes it and push. Then run ${run} again.`;
  if (next.length > 0) return { claims: next, files: files.filter((file) => next.some((claim) => claim.id === file.id)), wait };
  return { wait: wait || `The evidence for ${head} is judged already, and there is no newer file.` };
}

function readNow(repo, number) {
  const read = withCarried(readPullRequest(repo, number), (pr, use) => withGitAlone(repo, pr, use), log);
  return { pr: read.pr, result: judge(read), endings: endingsIn(read.comments, number) };
}

function readAgain(repo, number, last) {
  try {
    return readNow(repo, number);
  } catch (error) {
    log(`could not read #${String(number)} again, so this is what was known before: ${error.message.split('\n')[0]}`);
    return last;
  }
}

function tellFirstReview(number, { firstReview }, stoppedBy) {
  if (stoppedBy && firstReview?.goesOn) console.log(`\n⚠️ The first review is not finished: ${stoppedBy}\nWhat it found so far is posted. Run review-pr ${String(number)} again and it goes on.`);
  else if (stoppedBy && !firstReview) console.log(`\n⚠️ The first review ended early: ${stoppedBy}\nThe next one looks once, at what changed since.`);
  else if (firstReview?.stoppedAtTheLimit) console.log(`\n⚠️ The first review stopped after ${String(firstReview.looks)} looks, and the last one still found something serious. There may be more.`);
}

function movedOn(then, now, { kind, postedIn }) {
  if (now.pr.head.sha !== then.pr.head.sha) return 'a new commit was pushed';
  if (now.pr.base.ref !== then.pr.base.ref) return 'the base branch changed';
  if (kind !== 'words' && now.result.evidence?.text !== then.result.evidence?.text) return 'the claims were edited';
  const posted = postedIn(now.result);
  return posted && posted !== postedIn(then.result) ? ANOTHER : null;
}

const needsALook = (result) => !result.reviewed || result.firstReview?.goesOn === true;
const namesOf = (running) => running.map(({ name, url }) => `${name}: ${url}`).join(', ');

function openSession({ repo, number, sha, family, tool, dryRun }) {
  const { name, effort } = policy.reviewers[family];
  const by = { family, tool: tool ?? NOT_ON_MAIN };
  const settings = checkBeside(repo);
  let folder = null;
  const removeFolder = () => folder && rmSync(folder, { recursive: true, force: true });
  const onSignal = (signal) => {
    stopReviewers();
    settings.stop();
    removeFolder();
    process.exit(SIGNALS[signal]);
  };
  for (const signal of Object.keys(SIGNALS)) process.once(signal, onSignal);
  const post = (job, { pr, endings }, body) => {
    if (job.kind !== 'words') return postOnce(`repos/${repo}/pulls/${String(number)}/reviews`, { commit_id: pr.head.sha, event: 'COMMENT', body });
    postOnce(`repos/${repo}/issues/${String(number)}/comments`, { body });
    for (const id of endings)
      try {
        remove(`repos/${repo}/issues/comments/${String(id)}`);
        log(`took away the ending from before, comment ${String(id)}`);
      } catch (error) {
        log(`the new ending is there, but the one from before, comment ${String(id)}, could not be taken away: ${error.message}`);
      }
  };
  const clearFolder = () => {
    for (const name of readdirSync(folder)) if (name !== 'code') rmSync(join(folder, name), { recursive: true, force: true });
  };
  const look = async (then, { proof = null, words = false } = {}) => {
    folder ??= mkdtempSync(join(realpathSync(tmpdir()), 'review-pr-'));
    try {
      const context = { repo, pr: then.pr, before: then.result, by, folder, proof };
      const job = words ? plainWords(context) : proof ? evidenceReview(context) : then.result.onlyClaims ? claimsReview(context) : codeReview(context);
      job.prepare();
      log(`${name} (${job.effort ?? effort}) is at work on ${repo}#${String(number)} at ${short(then.pr.head.sha)}: ${job.what}. This takes a few minutes`);
      const started = Date.now();
      const record = await (job.searchesTwice ? fillInWithTwice : fillIn)(job, family, folder);
      log(`finished in ${String(Math.round((Date.now() - started) / 1000))}s`);
      if (dryRun) return void console.log(job.bodyOf(record));
      const now = readNow(repo, number);
      const moved = movedOn(then, now, job);
      if (moved === ANOTHER && words && !now.result.unexplained) {
        log('another run posted the ending in plain words meanwhile, so this one is not posted');
        return now;
      }
      if (moved) throw new Error(`${moved} during this review, so it was not posted. Run review-pr ${String(number)} again`);
      post(job, now, job.bodyOf(record));
      return readNow(repo, number);
    } finally {
      clearFolder();
    }
  };
  const close = () => {
    settings.stop();
    removeFolder();
    tidy(repo);
    for (const signal of Object.keys(SIGNALS)) process.off(signal, onSignal);
  };
  return { repo, number, sha, tool, dryRun, settings, look, close };
}

async function reviewCode({ repo, number, sha, tool, dryRun, look }, start, { newest, until }) {
  const { rounds, firstReview } = start.result;
  if (!dryRun && (rounds.length === 0 || firstReview?.goesOn))
    log(`a first review looks again until a look finds nothing serious, at most ${String(policy.firstReview.maxLooks)} times. Each look is posted at once. If this is stopped halfway, run it again and it goes on`);
  let now = await look(start);
  let stoppedBy = null;
  while (now && !stoppedBy && now.result.firstReview?.goesOn) {
    log(`look ${String(now.result.firstReview.looks)} of the first review found something serious, so it looks again`);
    const newer = newerCopy(tool, newest);
    if (newer) return { now, stoppedBy, newer: { ...newer, head: sha, until } };
    const { looks } = now.result.firstReview;
    try {
      now = await look(now);
      if (now.result.firstReview?.looks <= looks) stoppedBy = OUTDATED;
    } catch (error) {
      stoppedBy = error.message;
      now = readAgain(repo, number, now);
    }
  }
  return { now, stoppedBy };
}

function lookAtCI({ repo, number }, sha) {
  const { state, merged, head } = get(`repos/${repo}/pulls/${String(number)}`);
  if (state !== 'open') return { why: `#${String(number)} was ${merged ? 'merged' : 'closed'}` };
  if (head.sha !== sha) return { why: 'a new commit was pushed' };
  const { started, running, waiting, red } = ciNow(repo, sha);
  if (!started || running.length > 0) return { started, running, waiting, red };
  const now = readNow(repo, number);
  if (now.pr.head.sha !== sha) return { why: 'a new commit was pushed' };
  return { now, ci: { red: red(), waiting } };
}

async function waitForCI(session, sha, { until, startBy, everyMs }) {
  const again = `Run review-pr ${String(session.number)} again when it is done.`;
  let told = null;
  const tellOnce = (message) => {
    if (message !== told) log(message);
    told = message;
  };
  let running = [];
  let ci = {};
  for (;;) {
    let over = false;
    try {
      const seen = lookAtCI(session, sha);
      if (seen.why || seen.now) return seen;
      ({ running } = seen);
      ci = { waiting: seen.waiting };
      if (seen.started) tellOnce(`waiting for CI on ${short(sha)}, at most until ${new Date(until).toISOString().slice(11, 16)} UTC: ${namesOf(running)}`);
      else tellOnce(`waiting for CI to start on ${short(sha)}`);
      if (!seen.started && Date.now() >= startBy) return { why: `CI did not start on ${short(sha)}. Look whether the pull request has a conflict with its base branch` };
      over = Date.now() >= until;
      if (over) ci.red = seen.red();
    } catch (error) {
      if (!(error instanceof ApiFailed)) throw error;
      tellOnce(`could not look at CI, so it tries again: ${error.message.split('\n')[0]}`);
      over = Date.now() >= until;
    }
    if (over) return { why: `the limit is over, and CI is not done${running.length > 0 ? ` (${namesOf(running)})` : ''}. ${again}`, ci };
    await pause(everyMs);
  }
}

function newerCopy(tool, newest) {
  try {
    const found = newest();
    return found.commit === tool ? null : found;
  } catch (error) {
    log(`${error.message}. So it stays with this copy`);
    return null;
  }
}

async function explain(session, ended) {
  try {
    return { ...ended, now: await session.look(ended.now, { words: true }) };
  } catch (error) {
    if (session.dryRun) throw error;
    return { ...ended, now: readAgain(session.repo, session.number, ended.now), unwritten: error.message };
  }
}

function notWritten(number, { now: { pr, result }, unwritten }) {
  const run = `review-pr ${String(number)}`;
  const next = pr.merged
    ? `To try again: ${run} --explain`
    : result.unexplained
    ? `All else is done, so ${run} does only this the next time`
    : result.state === 'success'
      ? `The one from before stays and still counts. To try again: ${run} --explain`
      : `Now this comes first: ${result.description}`;
  return `the ending in plain words was not written: ${unwritten}. ${next}`;
}

async function finish(session, start, { newest, everyMs, maxMs, startMs, until }) {
  const began = Date.now();
  const limits = { until: until ?? began + maxMs, startBy: began + startMs, everyMs };
  const goesOn = (now, newer) => ({ now, newer: newer && { ...newer, head: session.sha, until: limits.until } });
  const explained = async (ended) => {
    if (!ended.now.result.unexplained) return ended;
    if (ended.red?.length > 0) return { ...ended, why: `CI ended red, so the ending in plain words waits, because a fix needs a new one. When CI is green, run review-pr ${String(session.number)} again` };
    const newer = newerCopy(session.tool, newest);
    return newer ? goesOn(ended.now, newer) : explain(session, ended);
  };
  const blocked = ({ result }) => result.blocking.some((finding) => finding.level !== 'claim');
  let now = start;
  for (;;) {
    if (needsALook(now.result)) return goesOn(now, newerCopy(session.tool, newest));
    if (blocked(now)) return { now, why: 'something blocks' };
    const seen = await waitForCI(session, now.pr.head.sha, limits);
    if (seen.why) return { now: readAgain(session.repo, session.number, now), why: seen.why, ...seen.ci };
    ({ now } = seen);
    const { ci } = seen;
    if (blocked(now)) return { now, ...ci, why: 'something blocks' };
    const proof = needsALook(now.result) ? null : proofFor(session.repo, now.pr, now.result.evidence);
    if (proof?.running) continue;
    if (!proof?.files && !now.result.onlyClaims) return explained({ now, ...ci, why: proof?.wait });
    const newer = newerCopy(session.tool, newest);
    if (newer) return goesOn(now, newer);
    if (proof) return explained({ now: await session.look(now, { proof }), ...ci, why: proof.wait });
    log('the claims were edited meanwhile, so it looks at those first');
    const looked = await reviewCode(session, now, { newest, until: limits.until });
    if (looked.newer) return looked;
    ({ now } = looked);
  }
}

function tellCI({ red = [], waiting = [], why }) {
  for (const { name, workflow, conclusion, url } of red) console.log(`\n🔴 CI ended red: ${name} of ${workflow} (${conclusion}): ${url}`);
  for (const { name, url } of waiting) console.log(`\n✋ ${name} waits for an approval: ${url}`);
  if (why) console.log(`\n🛑 It stopped: ${why}`);
}

export async function run(args, tool, { newest = newestTool, everyMs = policy.wait.everySeconds * 1000, maxMs = policy.wait.maxMinutes * 60_000, startMs = policy.wait.startMinutes * 60_000, head = null, until = null } = {}) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      with: { type: 'string' },
      wait: { type: 'boolean' },
      again: { type: 'boolean' },
      explain: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'any-author': { type: 'boolean' },
      settings: { type: 'boolean' },
      all: { type: 'boolean' },
    },
  });
  const repoHere = () => values.repo ?? sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  if (values.settings) {
    if (positionals.length > 0 || (values.all && values.repo)) throw new Error(USAGE);
    return tellSettings(values.all ? null : repoHere());
  }
  const number = Number(positionals[0]);
  const family = values.with ?? familyFrom(process.env);
  if (!Number.isInteger(number) || number < 1 || positionals.length !== 1 || values.all) throw new Error(USAGE);
  if (!tool && !values['dry-run']) throw new Error('--local runs a copy that may differ from main, so it only works with --dry-run');
  if (values.wait && values['dry-run']) throw new Error('--wait is for a review that is posted, so it does not go with --dry-run');
  if (values.explain && (values.wait || values.again)) throw new Error(USAGE);
  if (!Object.hasOwn(policy.reviewers, family ?? '')) throw new Error(`say who reviews: --with ${Object.keys(policy.reviewers).join(' or --with ')}`);
  const repo = repoHere();
  const start = readNow(repo, number);
  if (values.again) start.result.onlyClaims = null;
  const { pr, result: before } = start;
  const afterwards = values.explain && pr.merged === true;
  if (pr.state !== 'open' && !values['dry-run'] && !afterwards) throw new Error(`${repo}#${String(number)} is ${pr.state}`);
  if (head && pr.head.sha !== head) {
    tell(number, before);
    return tellCI({ why: 'a new commit was pushed' });
  }
  const { evidence } = before;
  if (evidence?.problems.length > 0 && !afterwards)
    throw new Error(`${repo} asks for evidence. Put this right in the description of #${String(number)} first, then run review-pr ${String(number)} again:\n- ${evidence.problems.join('\n- ')}`);
  if (values.explain && !afterwards && !values['dry-run'] && !before.unexplained && before.state !== 'success')
    throw new Error(`there is nothing to explain yet. First this: ${before.description}`);
  const reviewing = !values.explain && (needsALook(before) || values.again);
  const proof = reviewing || values.wait || values.explain ? null : proofFor(repo, pr, evidence);
  const explaining = values.explain || before.unexplained;
  if (!reviewing && !values.wait && !proof?.files && !explaining) {
    if (!proof) log(`${short(pr.head.sha)} is reviewed already; add --again for another review of the same commit`);
    tell(number, before);
    if (proof) console.log(`\n${proof.wait}`);
    return;
  }
  if (!mayReview(pr) && !values['any-author'])
    throw new Error(
      `${repo}#${String(number)} is by ${pr.user?.login ?? 'someone unknown'}, not by the owner, so it is not reviewed. ` +
        'Agents: do not add --any-author unless the owner asked for this review.',
    );
  const session = openSession({ repo, number, sha: pr.head.sha, family, tool, dryRun: values['dry-run'] });
  let ended = {};
  try {
    const { now, stoppedBy, newer } = reviewing ? await reviewCode(session, start, { newest, until }) : { now: proof?.files ? await session.look(start, { proof }) : start, stoppedBy: null };
    if (!now) return await session.settings.tell();
    ended = values.wait && !newer && (!stoppedBy || stoppedBy === OUTDATED) ? await finish(session, now, { newest, everyMs, maxMs, startMs, until }) : { now, newer };
    if (!values.wait && !stoppedBy && !newer && (values.explain || now.result.unexplained)) ended = await explain(session, ended);
    if (!ended.now) return await session.settings.tell();
    if (afterwards) {
      if (!ended.unwritten) console.log(`\n🎉 The ending of #${String(number)}, which is merged, is there: ${ended.now.result.words.at(-1).url}`);
    } else if (!ended.newer) {
      tell(number, ended.now.result);
      if (reviewing && !before.onlyClaims) tellFirstReview(number, ended.now.result, stoppedBy);
      if (proof?.wait) console.log(`\n${proof.wait}`);
      tellCI(ended);
      await session.settings.tell();
    }
    if (ended.unwritten) throw new Error(notWritten(number, ended));
  } finally {
    session.close();
  }
  if (!ended.newer) return;
  log(`review-pr has a newer version now, ${short(ended.newer.commit)}, and that one goes on`);
  const { run: goOn } = await import(pathToFileURL(join(ended.newer.folder, 'review/review.mjs')));
  return goOn(args.filter((arg) => arg !== '--again'), ended.newer.commit, { head: ended.newer.head, until: ended.newer.until });
}
