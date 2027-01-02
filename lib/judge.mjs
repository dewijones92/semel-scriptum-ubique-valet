import { claimsFrom, lineOf } from './evidence.mjs';
import { OldForm, beginsAsForm, decode, holdsForm, policy, wordsEffort } from './form.mjs';

const TRUSTED = ['OWNER', 'COLLABORATOR'];
const WEB_FLOW = 'web-flow';
const ANSWER = /^\s*(?:[-*]\s+)?`?(r\d+#\d+)`?[ \t]*:[ \t]*(\S.*)$/gim;
export const MIN_ANSWER_CHARS = 10;

export function short(sha) {
  return (sha ?? '').slice(0, 7);
}

export function plain(text) {
  return String(text)
    .replace(/\s+/g, ' ')
    .split(/(`[^`]*`)/)
    .map((part, index) => (index % 2 === 1 ? part : part.replaceAll('<', '&lt;').replace(/@(?=\w)/g, '@\u200b')))
    .join('')
    .trim();
}

export function inCell(text) {
  return plain(text).replaceAll('|', '\\|');
}

function wasNewest(tool, at, tools) {
  const posted = Date.parse(at);
  const overlap = policy.tool.overlapMinutes * 60_000;
  return tools.some(({ commit, since, until }) => commit === tool && Date.parse(since) <= posted && (!until || posted <= Date.parse(until) + overlap));
}

function formsFrom(reviews, number, kind, tools) {
  return reviews
    .filter((review) => TRUSTED.includes(review.author_association) && holdsForm(review.body, kind))
    .sort((a, b) => a.submitted_at.localeCompare(b.submitted_at) || a.id - b.id)
    .map((review) => {
      const posted = { at: review.submitted_at, url: review.html_url, commit: review.commit_id };
      try {
        const record = decode(review.body, kind);
        if (record.pr !== number) throw new Error(`it is about #${String(record.pr)}`);
        if (review.commit_id !== undefined && record.commit !== review.commit_id) throw new Error('it names another commit');
        return { ...posted, commit: record.commit, record, stale: !wasNewest(record.tool, posted.at, tools) };
      } catch (error) {
        return error instanceof OldForm ? { ...posted, old: true } : { ...posted, unreadable: error.message };
      }
    });
}

export function roundsFrom(reviews, number, tools) {
  return formsFrom(reviews, number, 'review', tools).map(({ record, ...posted }, index) => {
    const round = { number: index + 1, ...posted };
    if (!record) return round;
    if (record.round === round.number) return { ...round, record };
    return { ...round, unreadable: `it was made beside another review, as round ${String(record.round)}` };
  });
}

function wordsFrom(comments, number, tools) {
  const posted = comments.map((comment) => ({ ...comment, submitted_at: comment.updated_at }));
  return formsFrom(posted, number, 'words', tools);
}

const newestReadable = (words) => words.findLast(({ record }) => record);

function isEndingOf(number, body) {
  try {
    return beginsAsForm(body, 'words') && decode(body, 'words').pr === number;
  } catch (error) {
    return error instanceof OldForm;
  }
}

export function endingsIn(comments, number) {
  return comments.filter((comment) => TRUSTED.includes(comment.author_association) && isEndingOf(number, comment.body)).map(({ id }) => id);
}

export function plainWordsFrom(comments, number) {
  const newest = newestReadable(wordsFrom(comments ?? [], number, []));
  return newest ? { category: null, impact: null, ...newest.record.form, commit: newest.commit, at: newest.at, url: newest.url } : null;
}

export function reviewedAsAsked({ record, stale }) {
  if (!record || stale) return false;
  const { model, effort } = policy.reviewers[record.reviewer.family];
  return record.reviewer.model === model && record.reviewer.effort === effort;
}

function writtenAsAsked({ record, stale }) {
  if (!record || stale) return false;
  const { family, model, effort } = record.reviewer;
  return model === policy.reviewers[family].model && [wordsEffort(family), policy.reviewers[family].effort].includes(effort);
}

export function sawTheCode(round) {
  return reviewedAsAsked(round) && !round.record.only;
}

export function answersFrom(comments) {
  return comments
    .filter((comment) => TRUSTED.includes(comment.author_association) && !holdsForm(comment.body, 'words'))
    .flatMap((comment) =>
      [...(comment.body ?? '').matchAll(ANSWER)]
        .filter(([, , reason]) => reason.trim().length >= MIN_ANSWER_CHARS)
        .map(([, id, reason]) => ({ id: id.toLowerCase(), settled: true, why: reason.trim(), at: comment.updated_at })),
    );
}

export function findingsFrom(rounds, comments) {
  const said = [
    ...answersFrom(comments),
    ...rounds.filter(reviewedAsAsked).flatMap((round) => round.record.form.earlier.map((entry) => ({ ...entry, at: round.at, round: round.number }))),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return rounds.filter((round) => !round.old).flatMap((round) => {
    const reviewsSoFar = rounds.filter((other) => other.number <= round.number && reviewedAsAsked(other)).length;
    const listed = round.record?.form.findings ?? [
      {
        severity: 'unreadable',
        file: '',
        line: 0,
        title: `This review cannot be read: ${round.unreadable}`,
        why: 'Open the review itself.',
        fix: 'Run review-pr again, then answer this finding.',
      },
    ];
    return listed.map((finding, index) => {
      const id = `r${String(round.number)}#${String(index + 1)}`;
      const last = said.filter((entry) => entry.id === id && entry.at >= round.at && !(entry.round <= round.number)).at(-1);
      return {
        ...finding,
        id,
        round: round.number,
        reviewsSoFar,
        url: round.url,
        level: policy.levels[finding.severity] ?? 'medium',
        settled: last?.settled ?? false,
        said: last?.why ?? null,
        unchecked: last !== undefined && last.round === undefined,
      };
    });
  });
}

export function threadsLeft(threads) {
  return threads
    .filter((thread) => !thread.isResolved && thread.comments.nodes[0]?.author?.__typename !== 'Bot')
    .map(({ comments }) => {
      const [first] = comments.nodes;
      return {
        id: 'thread',
        round: 0,
        level: 'person',
        title: `${first?.author?.login ?? 'someone'}: ${first?.body ?? ''}`.slice(0, 160),
        url: first?.url ?? '',
        settled: false,
      };
    });
}

function holdsLine({ record }, line) {
  return record.claims.split('\n').includes(line);
}

function holds(judgement, claim) {
  return holdsLine(judgement, lineOf(claim));
}

function claimsBefore(rounds, evidence, counts) {
  const seen = rounds.findLast(counts).record.claims;
  return seen.split('\n').filter(Boolean).map((line) => {
    const judged = evidence.readable.findLast((judgement) => holdsLine(judgement, line))?.record.form.claims.find(({ id }) => line.startsWith(`${id} (`));
    return { line, judged: judged ?? null };
  });
}

function verdictOn(claim, { record, url, round, commit }) {
  const told = record.form.claims.filter((entry) => entry.id === claim.id);
  return {
    id: `claim ${claim.id}`,
    round: 0,
    level: 'claim',
    title: claim.text,
    why: told[0]?.why ?? 'The judgement says nothing about it.',
    fix: 'Make it true, or make its file show it, and run review-pr again.',
    url,
    settled: told.length === 1 && told[0].proven,
    claim,
    judgedIn: round,
    judgedOn: commit,
    artifacts: record.madeIn?.filter(({ id }) => id === claim.id).map(({ artifact }) => artifact) ?? record.artifacts,
  };
}

function evidenceFor(asked, posted, rounds, counts) {
  const judgements = posted.map((judgement) => ({ ...judgement, round: rounds.filter((round) => round.at <= judgement.at).length }));
  const readable = judgements.slice(judgements.findLastIndex((judgement) => judgement.unreadable) + 1).filter(counts);
  const newestOn = (claim) => readable.findLast((judgement) => holds(judgement, claim));
  return {
    ...asked,
    judgements,
    readable,
    verdicts: asked.claims.filter(newestOn).map((claim) => verdictOn(claim, newestOn(claim))),
    unjudged: asked.claims.filter((claim) => !newestOn(claim)),
  };
}

export function blocks(finding, findings) {
  if (finding.settled) return false;
  if (['person', 'claim'].includes(finding.level) || policy.alwaysBlock.includes(finding.level)) return true;
  if (finding.reviewsSoFar <= policy.otherLevelsBlockUntilRound) return true;
  return (
    policy.otherLevelsBlockBesideOnesThatAlwaysBlock &&
    findings.some((other) => other.round === finding.round && policy.alwaysBlock.includes(other.level))
  );
}

export function firstReviewOf(rounds, isOfThisCode) {
  const looks = rounds.filter(sawTheCode);
  if (looks.length === 0 || !looks.every(isOfThisCode)) return null;
  const foundSerious = looks.at(-1).record.form.findings.some((finding) => policy.alwaysBlock.includes(policy.levels[finding.severity]));
  const mayLookAgain = looks.length < policy.firstReview.maxLooks;
  return { looks: looks.length, goesOn: foundSerious && mayLookAgain, stoppedAtTheLimit: foundSerious && !mayLookAgain };
}

export function writtenByBot(pr, commits) {
  const author = pr.user?.login ?? '';
  return (
    policy.exemptBots.includes(author) &&
    commits.length > 0 &&
    commits.length === pr.commits &&
    commits.at(-1).sha === pr.head.sha &&
    commits.every(
      (commit) =>
        commit.author?.login === author &&
        [author, WEB_FLOW].includes(commit.committer?.login) &&
        commit.commit?.verification?.verified === true,
    )
  );
}

function several(count) {
  return `${String(count)} claim${count === 1 ? '' : 's'}`;
}

function counted(findings) {
  const said = { person: (count) => `${String(count)} from a person`, claim: (count) => `${several(count)} not proven` };
  return ['high', 'medium', 'low', 'person', 'claim']
    .map((level) => [level, findings.filter((finding) => finding.level === level).length])
    .filter(([, count]) => count > 0)
    .map(([level, count]) => said[level]?.(count) ?? `${String(count)} ${level}`)
    .join(', ');
}

export function judge({ pr, commits, reviews, comments, threads, onHead, tools, evidence: switchedOn, carried = null }) {
  const head = pr.head.sha;
  const run = `review-pr ${String(pr.number)}`;
  const rounds = roundsFrom(reviews, pr.number, tools);
  const byBot = writtenByBot(pr, commits);
  const asked = switchedOn && !byBot ? claimsFrom(pr.body) : null;
  const sameCode = [head, ...(carried ? [...carried.commits, carried.from] : [])];
  const readAt = short(carried?.from ?? head);
  const carriedOver = carried ? `carried over from ${readAt}` : '';
  const isForThisCode = (posted) => sameCode.includes(posted.commit) && posted.record?.base === pr.base.ref;
  const forThisCode = (posted) => isForThisCode(posted) && reviewedAsAsked(posted);
  const byOldCopy = (posted) => sameCode.includes(posted.commit) && (posted.old || posted.stale);
  const counts = (posted) => forThisCode(posted) && (!asked || posted.record.claims === asked.text);
  const evidence = asked && evidenceFor(asked, formsFrom(reviews, pr.number, 'evidence', tools), rounds, forThisCode);
  const findings = [...findingsFrom(rounds, comments), ...threadsLeft(threads), ...(evidence?.verdicts ?? [])];
  const blocking = findings.filter((finding) => blocks(finding, findings));
  const ignored = findings.filter((finding) => !finding.settled && !blocking.includes(finding));
  const codeWasSeen = rounds.some((round) => sawTheCode(round) && forThisCode(round));
  const reviewed = codeWasSeen && rounds.some(counts);
  const firstReview = firstReviewOf(rounds, forThisCode);
  const onlyClaims = codeWasSeen && !reviewed && evidence.problems.length === 0 && !firstReview?.goesOn ? { before: claimsBefore(rounds, evidence, forThisCode) } : null;
  const words = wordsFrom(comments, pr.number, tools);
  const say = (state, description, unexplained = false) => ({ state, description, unexplained, carried, words, reviewed, firstReview, onlyClaims, rounds, findings, blocking, ignored, evidence });
  const others = onHead.filter((other) => other.state === 'open' && other.number !== pr.number && other.head.sha === head && other.head.repo?.full_name === pr.head.repo?.full_name);
  if (others.length > 0)
    return say('failure', `❌ #${String(others[0].number)} has the same newest commit, and a status covers both: push a new commit to one`);
  if (byBot && blocking.length === 0) return say('success', '✅ Dependency update: no AI review needed');
  if (evidence?.problems.length > 0) return say('failure', `❌ Description: ${evidence.problems[0]}`);
  if (!reviewed) {
    const why = codeWasSeen
      ? `The claims changed after the review of ${readAt}`
      : rounds.some(byOldCopy)
        ? `The review of ${short(head)} came from an old copy of review-pr`
        : `No review of ${short(head)} yet`;
    return say('failure', `❌ ${why}. Run: ${run}`);
  }
  const unjudged = evidence?.unjudged ?? [];
  const left = unjudged.length;
  const proven = left === 0 && blocking.length === 0 ? (evidence?.claims.length ?? 0) : 0;
  const round = `round ${String(rounds.length)}${proven > 0 ? `, ${several(proven)} proven` : ''}${carried ? `, ${carriedOver}` : ''}`;
  if (blocking.length > 0)
    return say('failure', `❌ To deal with: ${counted(blocking)} (${round})${left > 0 ? `. And ${several(left)} ${left === 1 ? 'is' : 'are'} not judged yet: ${run}` : ''}`);
  const oldCopyJudged = (judgement) => byOldCopy(judgement) && (!judgement.record || unjudged.some((claim) => holds(judgement, claim)));
  if (left > 0 && evidence.judgements.some(oldCopyJudged)) return say('failure', `❌ The evidence for ${short(head)} was judged by an old copy of review-pr. Run: ${run}`);
  if (left > 0) return say('failure', `❌ ${several(left)} not judged for ${short(head)} yet${carried ? ` (review ${carriedOver})` : ''}. When CI is done, run: ${run}`);
  const newest = newestReadable(words) ?? words.at(-1) ?? {};
  if (!isForThisCode(newest) || !writtenAsAsked(newest)) {
    const why = newest.unreadable
      ? 'The ending in plain words cannot be read'
      : newest.old || byOldCopy(newest)
        ? `The ending in plain words for ${short(head)} came from an old copy of review-pr`
        : `Nothing else blocks, but ${short(head)} has no ending in plain words yet`;
    return say('failure', `❌ ${why}. Run: ${run}`, true);
  }
  if (ignored.length > 0) return say('success', `✅ Only low feedback left: ${counted(ignored)} ignored (${round})`);
  return say('success', `✅ Nothing left to deal with (${round})`);
}

export function report(pr, { description, findings, blocking }) {
  const mark = (finding) => (finding.settled ? '✅ settled' : blocking.includes(finding) ? '❌ to do' : '🙈 ignored');
  return [
    `## 🔍 #${String(pr.number)}: ${description}`,
    '',
    ...(findings.length > 0 ? ['| | Level | Id | Finding |', '|---|---|---|---|'] : []),
    ...findings.map((finding) => `| ${mark(finding)} | ${finding.level} | \`${finding.id}\` | [${inCell(finding.title).replace(/[[\]]/g, ' ')}](${finding.url}) |`),
    '',
  ].join('\n');
}
