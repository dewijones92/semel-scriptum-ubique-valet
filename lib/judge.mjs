import { OldForm, decode, holdsForm, policy } from './form.mjs';

const TRUSTED = ['OWNER', 'COLLABORATOR'];
const WEB_FLOW = 'web-flow';
const ANSWER = /^\s*(?:[-*]\s+)?`?(r\d+#\d+)`?[ \t]*:[ \t]*(\S.*)$/gim;
const MIN_ANSWER_CHARS = 10;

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

export function roundsFrom(reviews, number) {
  return reviews
    .filter((review) => TRUSTED.includes(review.author_association) && holdsForm(review.body))
    .sort((a, b) => a.submitted_at.localeCompare(b.submitted_at) || a.id - b.id)
    .map((review, index) => {
      const round = { number: index + 1, at: review.submitted_at, url: review.html_url, commit: review.commit_id };
      try {
        const record = decode(review.body);
        if (record.pr !== number) throw new Error(`it is about #${String(record.pr)}`);
        if (record.commit !== review.commit_id) throw new Error('it names another commit');
        if (record.round !== round.number) throw new Error(`it was made beside another review, as round ${String(record.round)}`);
        return { ...round, record };
      } catch (error) {
        return error instanceof OldForm ? { ...round, old: true } : { ...round, unreadable: error.message };
      }
    });
}

export function reviewedAsAsked({ record }) {
  if (!record) return false;
  const { model, effort } = policy.reviewers[record.reviewer.family];
  return record.reviewer.model === model && record.reviewer.effort === effort;
}

export function answersFrom(comments) {
  return comments
    .filter((comment) => TRUSTED.includes(comment.author_association))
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

export function blocks(finding, findings) {
  if (finding.settled) return false;
  if (finding.level === 'person' || policy.alwaysBlock.includes(finding.level)) return true;
  if (finding.reviewsSoFar <= policy.otherLevelsBlockUntilRound) return true;
  return (
    policy.otherLevelsBlockBesideOnesThatAlwaysBlock &&
    findings.some((other) => other.round === finding.round && policy.alwaysBlock.includes(other.level))
  );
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

function counted(findings) {
  return ['high', 'medium', 'low', 'person']
    .map((level) => [level, findings.filter((finding) => finding.level === level).length])
    .filter(([, count]) => count > 0)
    .map(([level, count]) => `${String(count)} ${level === 'person' ? 'from a person' : level}`)
    .join(', ');
}

export function judge({ pr, commits, reviews, comments, threads, onHead }) {
  const head = pr.head.sha;
  const rounds = roundsFrom(reviews, pr.number);
  const findings = [...findingsFrom(rounds, comments), ...threadsLeft(threads)];
  const blocking = findings.filter((finding) => blocks(finding, findings));
  const ignored = findings.filter((finding) => !finding.settled && !blocking.includes(finding));
  const reviewed = rounds.some((round) => round.commit === head && round.record?.base === pr.base.ref && reviewedAsAsked(round));
  const say = (state, description) => ({ state, description, reviewed, rounds, findings, blocking, ignored });
  const others = onHead.filter((other) => other.state === 'open' && other.number !== pr.number && other.head.sha === head && other.head.repo?.full_name === pr.head.repo?.full_name);
  if (others.length > 0)
    return say('failure', `❌ #${String(others[0].number)} has the same newest commit, and a status covers both: push a new commit to one`);
  if (writtenByBot(pr, commits) && blocking.length === 0) return say('success', '✅ Dependency update: no AI review needed');
  if (!reviewed) {
    const old = rounds.some((round) => round.commit === head && round.old);
    const why = old ? `The review of ${short(head)} came from an old copy of review-pr` : `No review of ${short(head)} yet`;
    return say('failure', `❌ ${why}. Run: review-pr ${String(pr.number)}`);
  }
  const round = `round ${String(rounds.length)}`;
  if (blocking.length > 0) return say('failure', `❌ To deal with: ${counted(blocking)} (${round})`);
  if (ignored.length > 0) return say('success', `✅ Only low feedback left: ${counted(ignored)} ignored (${round})`);
  return say('success', `✅ Nothing left to deal with (${round})`);
}

export function report(pr, { description, findings, blocking }) {
  const mark = (finding) => (finding.settled ? '✅ settled' : blocking.includes(finding) ? '❌ to do' : '🙈 ignored');
  return [
    `## 🔍 #${String(pr.number)}: ${description}`,
    '',
    ...(findings.length > 0 ? ['| | Level | Id | Finding |', '|---|---|---|---|'] : []),
    ...findings.map((finding) => `| ${mark(finding)} | ${finding.level} | \`${finding.id}\` | [${plain(finding.title).replaceAll('|', '\\|').replace(/[[\]]/g, ' ')}](${finding.url}) |`),
    '',
  ].join('\n');
}
