import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { claimsFrom, reportOf } from '../lib/evidence.mjs';
import { policy } from '../lib/form.mjs';
import { plain } from '../lib/judge.mjs';
import { gitIn } from '../review/git.mjs';
import { changeIn, withCopy } from '../review/kept.mjs';
import { log } from '../review/log.mjs';
import { codeReview, evidenceReview, fillIn, twiceLook } from '../review/review.mjs';
import { familyFrom, whenStopped } from '../review/reviewers.mjs';

const CASES = JSON.parse(readFileSync(new URL('cases.json', import.meta.url), 'utf8'));
const USAGE = 'usage: node exam/main.mjs [case ...] [--runs 1-5] [--at-once 1-2] [--with claude|gemini]';
const NOT_ON_MAIN = '0'.repeat(40);
const NOTHING_BEFORE = { rounds: [], findings: [], firstReview: null, onlyClaims: null, evidence: null, carried: null };
const SIGNED_BY = /^(?:co-authored-by|claude-session|signed-off-by):.*$/gim;
const MARKS = { caught: '✅', near: '❔', missed: '❌', quiet: '✅', alarm: '🚨', failed: '⚠️' };

const parentOf = (commit) => `${commit}^1`;
const blocks = ({ severity }) => policy.alwaysBlock.includes(policy.levels[severity]);

function asPullRequest({ repo, commit }) {
  const pr = { number: 1, state: 'closed', merged: true, merge_commit_sha: commit, base: { ref: 'main' }, head: { sha: commit } };
  const [title, ...body] = withCopy(repo, pr, ({ git }) => git('show', '--no-patch', '--format=%B', commit)).replace(SIGNED_BY, '').trim().split('\n');
  return { ...pr, title, body: body.join('\n').trim() };
}

function plant({ commit, planted }, folder) {
  const code = join(folder, 'code');
  for (const { file, was, is } of planted) {
    const path = join(code, file);
    const text = readFileSync(path, 'utf8');
    if (text.split(was).length !== 2) throw new Error(`${file} does not have the planted place exactly once`);
    writeFileSync(path, text.replace(was, () => is));
  }
  const git = gitIn(code);
  git('add', '--all');
  const made = git('-c', 'user.name=exam', '-c', 'user.email=exam@example.invalid', 'commit-tree', git('write-tree'), '-p', parentOf(commit), '-m', 'planted');
  const change = changeIn(git, parentOf(commit), made);
  writeFileSync(join(folder, 'change.diff'), `${change.stat()}\n\n${change.text()}\n`);
}

function proofIn({ claims }) {
  const lines = claims.map(({ line }) => `- ${line}`).join('\n');
  const read = claimsFrom(`## 📸 Evidence\n\n${lines}`);
  if (read.problems.length > 0) throw new Error(read.problems.join('; '));
  const files = read.claims.map(({ id }, index) => ({
    id, path: `test-0-${String(index + 1)}/${id}.xml`, job: 'test', workflow: 'CI', artifact: index + 1,
    content: reportOf([`<testcase classname="${claims[index].test.in}" name="${claims[index].test.name}" time="0.1"/>`]),
  }));
  return { claims: read.claims, files };
}

function jobFor(one, folder, family) {
  const context = { repo: one.repo, pr: asPullRequest(one), before: NOTHING_BEFORE, by: { family, tool: NOT_ON_MAIN }, folder };
  if (one.asks === 'evidence') return evidenceReview({ ...context, proof: proofIn(one) });
  const review = codeReview(context);
  return one.asks === 'twice' ? { ...twiceLook(folder), prepare: review.prepare } : review;
}

const wordsIn = ({ title = '', why, fix = '' }) => `${title} ${why} ${fix}`;

function isIt({ where, says }, finding) {
  const there = [finding.file, finding.existing?.file].some((file) => where.includes(file));
  const told = says.every((pattern) => new RegExp(pattern, 'i').test(wordsIn(finding)));
  return { there, told };
}

function gradedClaims({ claims }, form) {
  const wrong = claims.filter(({ line, proven }) => form.claims.find(({ id }) => line.startsWith(`${id} `)).proven !== proven);
  const others = form.claims.map(({ id, proven, why }) => ({ severity: proven ? 'proven' : 'not proven', title: id, why }));
  const seen = wrong.length === 0 ? 'caught' : wrong.some(({ proven }) => !proven) ? 'missed' : 'alarm';
  return { seen, by: null, others };
}

export function graded(one, form) {
  if (one.asks === 'evidence') return gradedClaims(one, form);
  const { findings } = form;
  if (!one.fault) return { seen: findings.some(blocks) ? 'alarm' : 'quiet', by: null, others: findings };
  const looks = findings.map((finding) => ({ finding, ...isIt(one.fault, finding) }));
  const best = looks.find(({ there, told }) => there && told) ?? looks.find(({ told }) => told) ?? looks.find(({ there }) => there);
  if (!best) return { seen: 'missed', by: null, others: findings };
  return { seen: best.there && best.told ? 'caught' : 'near', by: best.finding, others: findings.filter((finding) => finding !== best.finding) };
}

const remove = (folder) => rmSync(folder, { recursive: true, force: true });

async function sit(one, family, folders) {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'review-pr-'));
  folders.add(folder);
  const cost = { turns: 0, read: 0, again: 0, out: 0, ms: 0 };
  const heard = (used) => Object.keys(cost).forEach((key) => (cost[key] += used[key]));
  try {
    const job = jobFor(one, folder, family);
    job.prepare();
    if (one.planted) plant(one, folder);
    const { form } = await fillIn({ ...job, recordOf: (answer) => ({ form: answer }), heard }, family, folder);
    return { ...graded(one, form), cost };
  } catch (error) {
    return { seen: 'failed', by: null, others: [], cost, why: error.message.split('\n')[0] };
  } finally {
    remove(folder);
    folders.delete(folder);
  }
}

const placeOf = ({ file, line }) => `${file}:${String(line)}`;
const toldOf = ({ severity, title, why, fix, ...finding }) =>
  [`${severity}${finding.file ? ` ${placeOf(finding)}` : ''}: ${plain(title)}.`, plain(why), ...(finding.existing ? [`The other one: ${placeOf(finding.existing)}.`] : []), ...(fix ? [`Fix: ${plain(fix)}`] : [])].join(' ');

function detailsOf({ id, run, seen, by, others, why }) {
  const lines = [
    ...(why ? [`- ${why}`] : []),
    ...(by ? [`- **${seen === 'caught' ? 'The fault' : 'Look at this one yourself'}:** ${toldOf(by)}`] : []),
    ...others.map((one) => `- ${toldOf(one)}`),
  ];
  return `### ${MARKS[seen]} ${id}, run ${String(run)}\n\n${lines.join('\n') || '- Nothing was found.'}\n`;
}

const count = (results, ...seen) => results.filter((result) => seen.includes(result.seen)).length;
const number = (value) => Math.round(value).toLocaleString('en-GB');

function reportOn(cases, results, runs) {
  const rows = cases.map(({ id, from, asks }) => {
    const mine = results.filter((result) => result.id === id);
    const cost = (key) => number(mine.reduce((sum, result) => sum + result.cost[key], 0) / mine.length);
    return `| ${id} | ${from} | ${asks} | ${mine.map(({ seen, by }) => `${MARKS[seen]} ${seen}${by ? ` (${by.severity})` : ''}`).join(', ')} | ${cost('turns')} | ${cost('read')} | ${cost('out')} | ${number(mine.reduce((sum, result) => sum + result.cost.ms, 0) / mine.length / 1000)} |`;
  });
  const faults = results.filter(({ id }) => cases.find((one) => one.id === id).from !== 'no fault');
  const clean = results.filter((result) => !faults.includes(result));
  const all = (key) => number(results.reduce((sum, { cost }) => sum + cost[key], 0));
  return [
    `**${String(count(faults, 'caught'))} of ${String(faults.length)} faults caught, ${String(count(faults, 'near'))} near, ${String(count(faults, 'missed'))} missed. ${String(count(clean, 'alarm') + count(faults, 'alarm'))} false alarms, ${String(count(clean, 'quiet'))} of ${String(clean.length)} sound changes passed. ${String(count(results, 'failed'))} failed.**`,
    `${String(runs)} run${runs === 1 ? '' : 's'} of each case. In all ${all('turns')} turns, ${all('read')} tokens in (${all('again')} from the cache), ${all('out')} tokens out.`,
    ['| Case | From | Asks | Seen | Turns | Tokens in | Tokens out | Seconds |', '|---|---|---|---|---|---|---|---|', ...rows].join('\n'),
  ].join('\n\n');
}

function between(value, least, most) {
  const whole = Number(value);
  if (!Number.isInteger(whole) || whole < least || whole > most) throw new Error(USAGE);
  return whole;
}

export async function runExam(args, { all = CASES } = {}) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { runs: { type: 'string', default: '1' }, 'at-once': { type: 'string', default: '1' }, with: { type: 'string' } },
  });
  const runs = between(values.runs, 1, 5);
  const atOnce = between(values['at-once'], 1, 2);
  const family = values.with ?? familyFrom(process.env);
  if (!Object.hasOwn(policy.reviewers, family ?? '')) throw new Error(USAGE);
  const unknown = positionals.filter((id) => !all.some((one) => one.id === id));
  if (unknown.length > 0) throw new Error(`there is no case ${unknown.join(', ')}. There are: ${all.map(({ id }) => id).join(', ')}`);
  const cases = positionals.length > 0 ? all.filter(({ id }) => positionals.includes(id)) : all;
  const waiting = Array.from({ length: runs }, (_, index) => cases.map((one) => ({ one, run: index + 1 }))).flat();
  const planned = [...waiting];
  const results = new Map();
  const folders = new Set();
  const listenNoMore = whenStopped(() => folders.forEach(remove));
  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      log(`${next.one.id}, run ${String(next.run)}`);
      const result = { id: next.one.id, run: next.run, ...(await sit(next.one, family, folders)) };
      results.set(next, result);
      console.log(detailsOf(result));
    }
  };
  await Promise.all(Array.from({ length: atOnce }, work)).finally(listenNoMore);
  const inOrder = planned.map((one) => results.get(one));
  console.log(reportOn(cases, inOrder, runs));
  return inOrder;
}
