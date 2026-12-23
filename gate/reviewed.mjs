export const CONFIG = '.coderabbit.yaml';
export const CODERABBIT_LOGIN = 'coderabbitai[bot]';
export const CODERABBIT_APP = 'coderabbitai';
export const CODERABBIT_CHECK = 'CodeRabbit';
export const WEB_FLOW = 'web-flow';
export const REVIEWED_SUMMARY = 'Review completed';
export const FULL_REVIEW_MARKERS = ['<!-- actionable-findings-layout:v1 -->', '## Review comments'];
export const PAGE = 100;
export const MAX_PAGES = 10;
export const MAX_DESCRIPTION = 140;
export const PENDING_MINUTES = 30;
export const MAX_LISTED_COMMITS = 250;
export const JUDGING = '⏳ Judging whether CodeRabbit has reviewed';
export const JUDGE_ATTEMPTS = 3;

export class BadInput extends Error {}

export function canonicalNumber(text) {
  return /^[0-9]+$/.test(text) && text === String(Number(text));
}

export function short(sha) {
  return (sha ?? '').slice(0, 7);
}

function escapeRegex(ch) {
  return ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

export function globRegex(pattern) {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 3;
    } else if (pattern.startsWith('**', i)) {
      out += '.*';
      i += 2;
    } else if (pattern[i] === '*') {
      out += '[^/]*';
      i += 1;
    } else if (pattern[i] === '?') {
      out += '[^/]';
      i += 1;
    } else {
      out += escapeRegex(pattern[i]);
      i += 1;
    }
  }
  return new RegExp(`^${out}$`);
}

export function excludedBy(path, exclusions) {
  return exclusions.find((p) => globRegex(p).test(path)) ?? null;
}

export function exclusionsFrom(config) {
  const filters =
    config && typeof config === 'object' && !Array.isArray(config)
      ? (config.reviews?.path_filters ?? [])
      : [];
  return Array.isArray(filters)
    ? filters.filter((f) => typeof f === 'string' && f.startsWith('!')).map((f) => f.slice(1))
    : [];
}

export function nothingToReview(entries, exclusions, source) {
  const files = entries.map((f) => f.filename ?? '');
  if (files.length === 0)
    return [false, `the PR lists no changed files, so nothing is known to be filtered (${source})`];
  if (files.length >= PAGE * MAX_PAGES)
    return [
      false,
      `${String(files.length)} changed files, as many as this script reads, so the list may be partial (${source})`,
    ];
  const paths = entries.flatMap((f) => [
    f.filename ?? '',
    ...(typeof f.previous_filename === 'string' ? [f.previous_filename] : []),
  ]);
  const left = paths.filter((p) => !excludedBy(p, exclusions));
  if (left.length > 0) {
    const renamed = entries.filter((f) => f.previous_filename).length;
    return [
      false,
      `${String(left.length)} of ${String(paths.length)} changed path(s) left to review, first '${left[0]}' (${String(renamed)} rename(s), both of whose paths count; ${source})`,
    ];
  }
  const shown = files
    .slice(0, 5)
    .map((f) => `${f} by ${excludedBy(f, exclusions)}`)
    .join(', ');
  return [
    true,
    `all ${String(files.length)} changed file(s) are excluded from review (${shown}; ${source})`,
  ];
}

export function countedAsReviewed(run) {
  return run.conclusion === 'success' && (run.output?.summary ?? '').includes(REVIEWED_SUMMARY);
}

export function fullReview(review) {
  const body = review.body ?? '';
  return FULL_REVIEW_MARKERS.every((m) => body.includes(m));
}

export function described(run) {
  const title = (run.output?.title ?? '').replace(/\n/g, ' ').slice(0, 60);
  return `id=${String(run.id)} status=${String(run.status)} conclusion=${String(run.conclusion)} title='${title}'`;
}

export function minutesUnfinished(run, now) {
  const stamp = run.started_at ?? run.created_at ?? '';
  if (!/(Z|[+-]\d\d:\d\d)$/.test(stamp)) return null;
  const since = Date.parse(stamp);
  if (Number.isNaN(since)) return null;
  return (now.getTime() - since) / 60_000;
}

export function stillGoing(runs, now, pendingMinutes) {
  const live = [];
  const abandoned = [];
  for (const run of runs) {
    if (run.status === 'completed') continue;
    const age = minutesUnfinished(run, now);
    (age !== null && age <= pendingMinutes ? live : abandoned).push(run);
  }
  return [live, abandoned];
}

export function byCodeRabbit(reviews) {
  return reviews.filter((r) => r.user?.login === CODERABBIT_LOGIN);
}

export function botOnly(pr, commits, bots) {
  const author = pr.user?.login ?? '';
  if (!bots.includes(author)) return [false, `author=${author}`];
  if (commits.length === 0)
    return [false, `author=${author} but the PR lists no commits, so it is not exempt`];
  const others = [...new Set(commits.map((c) => c.author?.login ?? '(no GitHub account)'))]
    .filter((l) => l !== author)
    .sort();
  if (others.length > 0)
    return [
      false,
      `author=${author} but its ${String(commits.length)} commit(s) include ones by ${others.join(', ')}: review needed`,
    ];
  const touched = commits.filter(
    (c) => ![author, WEB_FLOW].includes(c.committer?.login) || c.commit?.verification?.verified !== true,
  );
  if (touched.length > 0)
    return [
      false,
      `author=${author} but ${String(touched.length)} commit(s) were not committed and signed by the bot or GitHub, first ${short(touched[0].sha)}, so someone may have changed them: review needed`,
    ];
  if (pr.commits !== commits.length)
    return [
      false,
      `author=${author} but ${String(commits.length)} commit(s) were read and the PR says it has ${String(pr.commits)} (GitHub lists at most ${String(MAX_LISTED_COMMITS)}), so the unread ones cannot be checked: review needed`,
    ];
  const last = commits.at(-1)?.sha ?? '';
  if (last !== pr.head.sha)
    return [
      false,
      `author=${author} but the commits read end at ${short(last)}, not the head ${short(pr.head.sha)}, so they may belong to another revision: review needed`,
    ];
  return [
    true,
    `author=${author} and all ${String(commits.length)} commit(s) by ${author}`,
  ];
}

export function peersOnHead(found, number, head) {
  return found
    .filter((p) => p.state === 'open' && p.number !== number && p.head?.sha === head)
    .map((p) => p.number)
    .sort((a, b) => a - b);
}

export function notExemptBecauseShared(sharedWith) {
  return `open PR(s) ${JSON.stringify(sharedWith)} share this head commit and the status is per commit, so an exemption judged on this PR's diff would certify theirs too: a CodeRabbit review is needed`;
}

export function eventHead(eventName, event, repo, number) {
  if (eventName === 'check_run') {
    for (const listed of event.check_run?.pull_requests ?? []) {
      const head = listed.head ?? {};
      const url = head.repo?.url ?? '';
      if (listed.number === number && url.endsWith(`/repos/${repo}`) && head.sha) return head.sha;
    }
    return null;
  }
  if (!['pull_request', 'pull_request_review'].includes(eventName)) return null;
  const pull = event.pull_request ?? {};
  const head = pull.head ?? {};
  if (pull.number !== number || (pull.state ?? 'open') !== 'open') return null;
  if (head.repo?.full_name !== repo || !head.sha) return null;
  return head.sha;
}

export function decide(
  pr,
  reviews,
  allRuns,
  commits,
  now,
  pendingMinutes = PENDING_MINUTES,
  sharedWith = [],
  bots = [],
) {
  const head = pr.head.sha;
  const runs = allRuns.filter((r) => r.app?.slug === CODERABBIT_APP);
  const [exempt, why] = botOnly(pr, commits, bots);
  let who = why;
  if (exempt && sharedWith.length > 0) who = `${who}, but ${notExemptBecauseShared(sharedWith)}`;
  else if (exempt)
    return ['success', '👍 Dependency update: no AI review needed', who];
  const finished = runs.filter(countedAsReviewed);
  if (finished.length > 0) {
    const title = (finished[0].output?.title ?? '').replace(/\n/g, ' ').slice(0, 40);
    return [
      'success',
      `CodeRabbit finished reviewing ${short(head)} (${title})`,
      `${who}; CodeRabbit check run on the head concluded success with '${REVIEWED_SUMMARY}': ${described(finished[0])}`,
    ];
  }
  const onHead = byCodeRabbit(reviews).filter((r) => r.commit_id === head);
  const full = onHead.filter(fullReview);
  if (full.length > 0) {
    const states = [...new Set(full.map((r) => r.state))].sort().join(', ');
    return [
      'success',
      `CodeRabbit reviewed ${short(head)}`,
      `${who}; ${String(full.length)} full CodeRabbit review(s) on the head, with its review markers (states ${states})`,
    ];
  }
  if (onHead.length > 0)
    who = `${who}; ${String(onHead.length)} CodeRabbit review(s) on the head lack its full-review markers (chat replies?)`;
  const [running, abandoned] = stillGoing(runs, now, pendingMinutes);
  if (abandoned.length > 0) {
    const stamps = abandoned
      .map(
        (r) =>
          `${described(r)} started_at=${String(r.started_at)} created_at=${String(r.created_at)}`,
      )
      .join(', ');
    who = `${who}; ignored ${String(abandoned.length)} unfinished CodeRabbit run(s) going for more than ${String(pendingMinutes)} min or of unknown age, taken as abandoned (${stamps})`;
  }
  if (running.length > 0)
    return [
      'pending',
      `⏳ CodeRabbit is reviewing ${short(head)}`,
      `${who}; CodeRabbit check run still going: ${described(running[0])}`,
    ];
  const seen = runs.map(described).join('; ') || 'no CodeRabbit check run';
  return [
    'failure',
    `👎 CodeRabbit has not reviewed ${short(head)}: comment @coderabbitai review on the PR`,
    `${who}; no full CodeRabbit review on the head and no CodeRabbit check that concluded success with '${REVIEWED_SUMMARY}' (${seen})`,
  ];
}

export function prNumbersFromEvent(eventName, event, dispatchedNumber) {
  if (['pull_request', 'pull_request_review'].includes(eventName))
    return { numbers: [event.pull_request.number] };
  if (eventName === 'issue_comment') {
    const issue = event.issue ?? {};
    if (!issue.pull_request || issue.state !== 'open')
      return { numbers: [], note: `comment on #${String(issue.number)}, which is not an open pull request; ignored` };
    return { numbers: [issue.number] };
  }
  if (eventName === 'workflow_dispatch') {
    if (!dispatchedNumber)
      return { numbers: [], note: 'workflow_dispatch without a PR number; nothing to do' };
    if (!canonicalNumber(dispatchedNumber))
      throw new BadInput(
        `workflow_dispatch PR number '${dispatchedNumber}' is not written plainly (digits only, no sign, space or leading zero): its concurrency group ai-review-${dispatchedNumber} would not queue behind the PR's own runs, so nothing was judged or posted; dispatch again with the bare number`,
      );
    return { numbers: [Number(dispatchedNumber)] };
  }
  if (eventName === 'check_run') {
    const run = event.check_run ?? {};
    const app = run.app?.slug;
    if (app !== CODERABBIT_APP)
      return {
        numbers: [],
        note: `check_run '${String(run.name)}' from app '${String(app)}', not '${CODERABBIT_APP}'; ignored`,
      };
    const listed = (run.pull_requests ?? []).map((p) => p.number);
    if (listed.length > 0)
      return {
        numbers: listed,
        note: `CodeRabbit check run ${described(run)} on ${short(run.head_sha)}: PRs ${listed.join(', ')} from the event`,
      };
    return { numbers: [], lookupHead: run.head_sha };
  }
  return { numbers: [], note: `event '${eventName}' is not one this gate reads; nothing to do` };
}
