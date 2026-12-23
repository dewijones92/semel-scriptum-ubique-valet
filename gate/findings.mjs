import { CODERABBIT_LOGIN, byCodeRabbit, fullReview } from './reviewed.mjs';

const KNOWN_SECTIONS = ['Architecture Findings', 'Inline Comments'];
const ROW = /<!-- actionable-architecture-row:start -->([\s\S]*?)<!-- actionable-architecture-row:end -->/g;
const ROW_SEVERITY = /<!-- severity:([a-z]+) -->/;
const ROW_IS_CONTEXT = /Architecture context<\/summary>\s*(?:<dl><dd>)?\s*$/;
const COMMENT_ID = /<!-- cr-comment:v1:(\w+) -->/g;
const LINKED_ID = /#finding-(\w+)/g;
const LISTED_SEVERITY = /<strong>(Critical|Major|Minor|Trivial|Nitpick|Info)<\/strong>/i;
const LISTED_TITLE = /<div><strong>([\s\S]*?)<\/strong><\/div>/;
const THREAD_BADGE = /^\*\*(?:<picture>.*?<\/picture>)?\s*([A-Za-z]+)\*\* · /gm;
const LISTED_COUNT =
  /alt="(?!(?:Critical|Major|Minor|Trivial|Info)")[^"]+"[^<>]*><\/picture><\/sub> · (\d+)<\/summary>/g;
const CONTEXT_CHARS = 200;
const PLAIN_CHARS = 4000;
const ANSWER = /^\s*(?:[-*]\s+)?`?(r\d+#\d+)`?\s*:\s*(\S.*)$/gim;
const MIN_ANSWER_CHARS = 10;
const TRUSTED = ['OWNER', 'COLLABORATOR'];

export function levelOf(severity, policy) {
  return policy.levels[(severity ?? '').toLowerCase()] ?? policy.unknownLevel;
}

function plain(text) {
  return text
    .slice(0, PLAIN_CHARS)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function unreadable(what) {
  return { kind: 'unreadable', severity: null, title: `This gate could not read ${what}: look at the review itself` };
}

export function commentIds(body) {
  return [...body.matchAll(COMMENT_ID)].map((match) => match[1]);
}

export function bodyFindings(body, threadIds) {
  const found = [];
  for (const match of body.matchAll(ROW)) {
    const severity = ROW_SEVERITY.exec(match[1])?.[1] ?? null;
    found.push({
      at: match.index,
      kind: 'architecture',
      severity,
      title: plain(match[1]),
      context: ROW_IS_CONTEXT.test(body.slice(Math.max(0, match.index - CONTEXT_CHARS), match.index)),
    });
  }
  let previous = 0;
  for (const match of body.matchAll(COMMENT_ID)) {
    const from = Math.max(body.lastIndexOf('<li><div>', match.index), previous);
    const item = body.slice(from, match.index);
    previous = match.index;
    if (threadIds.has(match[1])) continue;
    found.push({
      at: match.index,
      kind: 'comment',
      severity: LISTED_SEVERITY.exec(item)?.[1].toLowerCase() ?? null,
      title: plain(LISTED_TITLE.exec(item)?.[1] ?? item),
      context: false,
    });
  }
  const listed = new Set(commentIds(body));
  for (const id of new Set([...body.matchAll(LINKED_ID)].map((match) => match[1])))
    if (!threadIds.has(id) && !listed.has(id))
      found.push({ at: body.length, ...unreadable('an inline comment that has no thread'), context: false });
  const announced = [...body.matchAll(LISTED_COUNT)].reduce((sum, match) => sum + Number(match[1]), 0);
  if (announced !== commentIds(body).length)
    found.push({ at: body.length, ...unreadable('every comment listed in the review'), context: false });
  const severities = body.split('<!-- severity:').length - 1;
  const rows = found.filter((finding) => finding.kind === 'architecture').length;
  if (severities !== rows) found.push({ at: body.length, ...unreadable('every architecture finding'), context: false });
  for (const [, heading] of body.matchAll(/^#### (.+)$/gm)) {
    const name = heading.trim();
    if (!KNOWN_SECTIONS.includes(name))
      found.push({ at: body.length, ...unreadable(`the section "${name.slice(0, 40)}"`), context: false });
    else if (name === 'Architecture Findings' && rows === 0)
      found.push({ at: body.length, ...unreadable('the architecture findings'), context: false });
  }
  if (!fullReview({ body })) found.push({ at: 0, ...unreadable('a review with an unknown layout'), context: false });
  return found.sort((a, b) => a.at - b.at);
}

export function threadFindings(body) {
  const badges = [...body.matchAll(THREAD_BADGE)];
  if (badges.length === 0) return [{ severity: null, title: plain(body).slice(0, 160) }];
  return badges.map((badge, index) => {
    const part = body.slice(badge.index + badge[0].length, badges[index + 1]?.index);
    const title = part.split('\n').find((line) => /^\*\*[^<].*\*\*\s*$/.test(line.trim()));
    return { severity: badge[1].toLowerCase(), title: plain(title ?? part).replace(/\*\*/g, '') };
  });
}

export function answersFrom(comments) {
  const answers = [];
  for (const comment of comments) {
    if (!TRUSTED.includes(comment.author_association)) continue;
    for (const match of (comment.body ?? '').matchAll(ANSWER)) {
      if (match[2].trim().length < MIN_ANSWER_CHARS) continue;
      answers.push({ id: match[1].toLowerCase(), at: comment.updated_at ?? comment.created_at });
    }
  }
  return answers;
}

function byRabbit(login) {
  return login === CODERABBIT_LOGIN || `${login}[bot]` === CODERABBIT_LOGIN;
}

export function collectFindings(reviews, threads, comments, policy) {
  const rounds = byCodeRabbit(reviews)
    .filter((review) => (review.body ?? '').trim() !== '')
    .sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? ''));
  const roundOf = new Map(rounds.map((review, index) => [review.id, index + 1]));
  const answers = answersFrom(comments);
  const theirs = threads.filter((thread) => byRabbit(thread.comments.nodes[0]?.author?.login ?? ''));
  const threadIds = new Set(theirs.flatMap((thread) => commentIds(thread.comments.nodes[0].body)));
  const findings = [];
  rounds.forEach((review, index) => {
    bodyFindings(review.body, threadIds).forEach((found, position) => {
      const id = `r${String(index + 1)}#${String(position + 1)}`;
      const level = levelOf(found.severity, policy);
      if (found.context && !policy.alwaysBlock.includes(level)) return;
      findings.push({
        id,
        kind: found.kind,
        round: index + 1,
        level,
        severity: found.severity ?? 'unknown',
        title: found.title.slice(0, 160),
        settled: answers.some((answer) => answer.id === id && answer.at > review.submitted_at),
        url: review.html_url,
      });
    });
  });
  for (const thread of threads) {
    const first = thread.comments.nodes[0];
    if (!first) continue;
    if (!theirs.includes(thread)) {
      findings.push({
        id: 'thread',
        kind: 'person',
        round: null,
        level: 'person',
        severity: 'person',
        title: `${first.author?.login || 'someone'}: ${plain(first.body).slice(0, 120)}`,
        settled: thread.isResolved,
        url: first.url,
      });
      continue;
    }
    for (const { severity, title } of threadFindings(first.body))
      findings.push({
        id: 'thread',
        kind: 'thread',
        round: roundOf.get(first.pullRequestReview?.databaseId) ?? 1,
        level: levelOf(severity, policy),
        severity: severity ?? 'unknown',
        title: title.slice(0, 160),
        settled: thread.isResolved,
        url: first.url,
      });
  }
  return { findings, rounds: rounds.length };
}

export function blocks(finding, findings, policy) {
  if (finding.settled) return false;
  if (finding.kind === 'person' || policy.alwaysBlock.includes(finding.level)) return true;
  if (finding.round <= policy.otherLevelsBlockUntilRound) return true;
  return (
    policy.otherLevelsBlockBesideOnesThatAlwaysBlock &&
    findings.some((other) => other.round === finding.round && policy.alwaysBlock.includes(other.level))
  );
}

function counted(findings) {
  const counts = new Map();
  for (const { level } of findings) counts.set(level, (counts.get(level) ?? 0) + 1);
  return ['high', 'medium', 'low', 'person']
    .filter((level) => counts.has(level))
    .map((level) => `${String(counts.get(level))} ${level === 'person' ? 'from a person' : level}`)
    .join(', ');
}

export function verdict(findings, rounds, policy) {
  const blocking = findings.filter((finding) => blocks(finding, findings, policy));
  const ignored = findings.filter((finding) => !finding.settled && !blocking.includes(finding));
  const round = rounds === 0 ? 'no findings' : `round ${String(rounds)}`;
  if (blocking.length > 0)
    return { state: 'failure', description: `👎 To deal with: ${counted(blocking)} (${round})`, blocking, ignored };
  if (ignored.length > 0)
    return { state: 'success', description: `👍 Only low feedback left: ${counted(ignored)} ignored (${round})`, blocking, ignored };
  return { state: 'success', description: `👍 Nothing left to deal with (${round})`, blocking, ignored };
}

export function summary(number, result, findings) {
  const row = (finding, mark) =>
    `| ${mark} | ${finding.level} | ${finding.round === null ? '-' : String(finding.round)} | ${finding.id === 'thread' ? 'thread' : `\`${finding.id}\``} | [${finding.title.replace(/[|[\]]/g, ' ')}](${finding.url}) |`;
  const rows = [
    ...result.blocking.map((finding) => row(finding, '👎 to do')),
    ...result.ignored.map((finding) => row(finding, '🙈 ignored')),
    ...findings.filter((finding) => finding.settled).map((finding) => row(finding, '✅ settled')),
  ];
  return [
    `## 🐰 PR #${String(number)}: ${result.description}`,
    '',
    ...(rows.length > 0 ? ['| | Level | Round | Id | Finding |', '|---|---|---|---|---|', ...rows, ''] : []),
    'Settle a `thread` by resolving it. A finding with an id like `r1#2` has no thread: settle it with a PR comment such as',
    '`r1#2: fixed in abc1234` or `r1#2: not doing this, because …`.',
    '',
  ].join('\n');
}
