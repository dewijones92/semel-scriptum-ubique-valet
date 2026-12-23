import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import {
  BadInput,
  CODERABBIT_CHECK,
  CONFIG,
  JUDGE_ATTEMPTS,
  JUDGING,
  MAX_DESCRIPTION,
  MAX_PAGES,
  PAGE,
  PENDING_MINUTES,
  botOnly,
  byCodeRabbit,
  decide,
  eventHead,
  exclusionsFrom,
  notExemptBecauseShared,
  nothingToReview,
  peersOnHead,
  prNumbersFromEvent,
  short,
} from './reviewed.mjs';
import { collectFindings, summary, verdict } from './findings.mjs';

const policy = JSON.parse(readFileSync(new URL('../policy.json', import.meta.url), 'utf8'));

const CENTRAL = 'coderabbit';
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

class ApiFailed extends Error {}

function log(message) {
  console.info(`dewidebug ai-review: ${message}`);
}

function run(command, args, input) {
  try {
    return {
      ok: true,
      out: execFileSync(command, args, {
        encoding: 'utf8',
        input,
        maxBuffer: MAX_OUTPUT_BYTES,
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    };
  } catch (error) {
    return { ok: false, out: String(error.stderr ?? error.message) };
  }
}

function ghApi(path, { method = 'GET', fields = [], missingOk = false } = {}) {
  const args = ['api', '-X', method, path, ...fields.flatMap((f) => ['-f', f])];
  const result = run('gh', args);
  if (!result.ok) {
    if (missingOk && result.out.includes('404')) return null;
    throw new ApiFailed(`gh api -X ${method} ${path} failed: ${result.out.trim().slice(0, 300)}`);
  }
  try {
    return JSON.parse(result.out || 'null');
  } catch (error) {
    throw new ApiFailed(
      `gh api -X ${method} ${path} answered something that is not JSON (${error.message})`,
    );
  }
}

function ghPages(path, maxPages = MAX_PAGES) {
  const items = [];
  for (let page = 1; maxPages === null || page <= maxPages; page++) {
    const joiner = path.includes('?') ? '&' : '?';
    const batch = ghApi(`${path}${joiner}per_page=${String(PAGE)}&page=${String(page)}`) ?? [];
    items.push(...batch);
    if (batch.length < PAGE) break;
  }
  return items;
}

function othersOnHead(repo, number, head) {
  return peersOnHead(ghPages(`repos/${repo}/commits/${head}/pulls`), number, head);
}

const THREADS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved
          comments(first: 1) {
            nodes { url body author { login } pullRequestReview { databaseId } }
          }
        }
      }
    }
  }
}`;

function reviewThreads(repo, number) {
  const [owner, name] = repo.split('/');
  const threads = [];
  let after = null;
  do {
    const args = ['api', 'graphql', '-f', `query=${THREADS}`, '-f', `owner=${owner}`, '-f', `name=${name}`];
    args.push('-F', `number=${String(number)}`);
    if (after) args.push('-f', `after=${after}`);
    const result = run('gh', args);
    if (!result.ok) throw new ApiFailed(`reading the review threads failed: ${result.out.trim().slice(0, 300)}`);
    const page = JSON.parse(result.out).data?.repository?.pullRequest?.reviewThreads;
    if (!page) throw new ApiFailed('reading the review threads answered without any threads');
    threads.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return threads;
}

function judgeFindings(repo, number, reviews, reviewed) {
  const threads = reviewThreads(repo, number);
  const comments = ghPages(`repos/${repo}/issues/${String(number)}/comments`, null);
  const { findings, rounds } = collectFindings(reviews, threads, comments, policy);
  const result = verdict(findings, rounds, policy);
  for (const finding of findings)
    log(
      `PR #${String(number)} ${finding.id} round=${String(finding.round)} level=${finding.level} severity=${finding.severity} settled=${String(finding.settled)} blocks=${String(result.blocking.includes(finding))}: ${finding.title.slice(0, 80)}`,
    );
  const file = process.env['GITHUB_STEP_SUMMARY'];
  const shown = reviewed ? result : { ...result, description: `⏳ Not fully reviewed yet. So far: ${result.description}` };
  if (file) appendFileSync(file, summary(number, shown, findings));
  return result;
}

function postStatus(repo, head, state, context, description, targetUrl) {
  const shown = description
    .replaceAll('👍', '✅')
    .replaceAll('👎', '❌')
    .replace(/[\u{10000}-\u{10FFFF}]/gu, '')
    .slice(0, MAX_DESCRIPTION);
  ghApi(`repos/${repo}/statuses/${head}`, {
    method: 'POST',
    fields: [
      `state=${state}`,
      `context=${context}`,
      `description=${shown}`,
      `target_url=${targetUrl}`,
    ],
  });
  log(`posted ${context}=${state} on ${short(head)}: ${shown}`);
}

function postJudging(repo, head, context, targetUrl) {
  postStatus(repo, head, 'pending', context, `${JUDGING} ${short(head)}`, targetUrl);
}

function baseExclusions(repo, base) {
  const own = exclusionsAt(repo, base);
  if (own.config && own.config.inheritance !== true) return [own.exclusions, own.source];
  const central = exclusionsAt(`${repo.split('/')[0]}/${CENTRAL}`, null);
  return [[...own.exclusions, ...central.exclusions], `${own.source}; ${central.source}`];
}

function exclusionsAt(repo, ref) {
  const where = `${CONFIG} of ${repo} at ${ref ? `base ${short(ref)}` : 'its default branch'}`;
  const nothing = (source, config = null) => ({ exclusions: [], source, config });
  const found = ghApi(`repos/${repo}/contents/${CONFIG}${ref ? `?ref=${ref}` : ''}`, { missingOk: true });
  if (!found) return nothing(`no ${where}`);
  const yaml = Buffer.from(found.content ?? '', 'base64').toString('utf8');
  const parsed = run('yq', ['-o=json', '.'], yaml);
  if (!parsed.ok)
    return nothing(`${where} could not be read (${parsed.out.trim()})`, {});
  let config;
  try {
    config = JSON.parse(parsed.out || 'null');
  } catch (error) {
    return nothing(`${where} could not be read (${error.message})`, {});
  }
  const exclusions = exclusionsFrom(config);
  return {
    exclusions,
    source: `${where}: ${String(exclusions.length)} exclusion(s) ${JSON.stringify(exclusions)}`,
    config: config ?? {},
  };
}

function judge(repo, number, context, targetUrl, pendingMinutes, hintedHead, recovering) {
  if (hintedHead) postJudging(repo, hintedHead, context, targetUrl);
  const pr = ghApi(`repos/${repo}/pulls/${String(number)}`);
  const head = pr.head.sha;
  const headRepo = pr.head.repo?.full_name ?? '(deleted)';
  const author = pr.user?.login ?? '';
  if (pr.state === 'open' && head !== hintedHead && headRepo === repo)
    postJudging(repo, head, context, targetUrl);
  let stranded = [];
  if (hintedHead && (head !== hintedHead || pr.state !== 'open')) {
    stranded = othersOnHead(repo, number, hintedHead);
    log(
      `PR #${String(number)} is no longer open at ${short(hintedHead)} (head ${short(head)}, ${String(pr.state)}), which this run marked pending; open PR(s) ${JSON.stringify(stranded)} on ${short(hintedHead)} are judged again`,
    );
  }
  if (pr.state !== 'open') {
    log(`PR #${String(number)} is ${String(pr.state)}; no status set`);
    return { settled: true, stranded };
  }
  const base = pr.base.sha;
  const reviews = ghPages(`repos/${repo}/pulls/${String(number)}/reviews`, null);
  const checks =
    ghApi(
      `repos/${repo}/commits/${head}/check-runs?check_name=${CODERABBIT_CHECK}&per_page=${String(PAGE)}`,
    ) ?? {};
  const runs = checks.check_runs ?? [];
  let commits = [];
  let shared = null;
  if (policy.exemptBots.includes(author)) {
    commits = ghPages(`repos/${repo}/pulls/${String(number)}/commits`);
    shared = othersOnHead(repo, number, head);
  }
  const now = new Date();
  let [state, description, reason] = decide(
    pr,
    reviews,
    runs,
    commits,
    now,
    pendingMinutes,
    shared ?? [],
    policy.exemptBots,
  );
  const botExempt = (shared ?? []).length === 0 && botOnly(pr, commits, policy.exemptBots)[0];
  let unexempted = decide(pr, reviews, runs, [], now, pendingMinutes);
  const reviewed = unexempted[0] === 'success';
  const result = botExempt ? null : judgeFindings(repo, number, reviews, reviewed);
  if (reviewed) {
    const { state: found, description: says } = result ?? judgeFindings(repo, number, reviews, reviewed);
    unexempted = [found, says, `${unexempted[2]}; ${says}`];
  }
  if (!botExempt && reviewed) [state, description, reason] = unexempted;
  let exempted = botExempt && unexempted[0] !== 'success';
  if (state === 'failure' && !reviewed) {
    const [exclusions, source] = baseExclusions(repo, base);
    const files = ghPages(`repos/${repo}/pulls/${String(number)}/files`);
    const [skipped, why] = nothingToReview(files, exclusions, source);
    log(
      `PR #${String(number)} files against CodeRabbit's path filters: nothing-to-review=${String(skipped)} (${why})`,
    );
    if (skipped) {
      shared ??= othersOnHead(repo, number, head);
      if (shared.length > 0) {
        reason = `${reason}; every changed file is filtered out, but ${notExemptBecauseShared(shared)}`;
      } else if (result?.state === 'failure') {
        reason = `${why}, but earlier feedback is still open`;
        description = result.description;
      } else {
        state = 'success';
        reason = `${why}; CodeRabbit says 'No files to review' for such a PR`;
        description = `👍 Nothing for CodeRabbit to review in ${short(head)}: every changed file is filtered out`;
        exempted = true;
      }
    }
  }
  const theirs = byCodeRabbit(reviews);
  const onCommits = [...new Set(theirs.map((r) => short(r.commit_id)))].sort().join(', ');
  log(
    `PR #${String(number)} head=${head} author=${author} head-repo=${headRepo} coderabbit-reviews=${String(theirs.length)} (on commits ${onCommits}) coderabbit-check-runs=${String(runs.length)} -> ${context}=${state} (${reason})`,
  );
  if (headRepo !== repo) {
    log(
      `PR #${String(number)} comes from a fork (${headRepo}): this run's token cannot post statuses, so ${context} is not set and the PR cannot pass until the ruleset is relaxed`,
    );
    return { settled: true, stranded };
  }
  const again = ghApi(`repos/${repo}/pulls/${String(number)}`);
  const headNow = again.head.sha;
  const baseNow = again.base.sha;
  if (headNow !== head || baseNow !== base) {
    log(
      `PR #${String(number)} moved while it was judged (head ${short(head)} -> ${short(headNow)}, base ${short(base)} -> ${short(baseNow)}), so what was read may mix revisions: ${context}=${state} is not posted and ${short(head)} keeps its pending`,
    );
    const headRepoNow = again.head.repo?.full_name ?? '(deleted)';
    if (again.state === 'open' && headNow !== head && headRepoNow === repo)
      postJudging(repo, headNow, context, targetUrl);
    return { settled: false, stranded };
  }
  if (exempted && recovering) {
    [state, description, reason] = unexempted;
    log(
      `PR #${String(number)} is judged on another PR's run, so its exemption is not posted: ${context}=${state} instead (${reason}); its own runs post the exemption, or gh workflow run ai-review.yml -f pr=${String(number)}`,
    );
  } else if (exempted) {
    const peers = othersOnHead(repo, number, head);
    if (peers.length > 0) {
      [state, description, reason] = unexempted;
      log(
        `PR #${String(number)}: open PR(s) ${JSON.stringify(peers)} reached head ${short(head)} while it was judged, so the exemption is withdrawn and ${context}=${state} is posted instead (${reason})`,
      );
    }
  }
  postStatus(repo, head, state, context, description, targetUrl);
  if (exempted && !recovering && state === 'success') {
    const late = othersOnHead(repo, number, head);
    if (late.length > 0) {
      [state, description, reason] = unexempted;
      log(
        `PR #${String(number)}: open PR(s) ${JSON.stringify(late)} reached head ${short(head)} as its exemption was posted, so ${context}=${state} is posted over it (${reason})`,
      );
      postStatus(repo, head, state, context, description, targetUrl);
    }
  }
  return { settled: true, stranded };
}

function judgeUntilSettled(
  repo,
  number,
  context,
  targetUrl,
  pendingMinutes,
  hintedHead = null,
  recovering = false,
) {
  const stranded = [];
  for (let attempt = 1; attempt <= JUDGE_ATTEMPTS; attempt++) {
    const result = judge(repo, number, context, targetUrl, pendingMinutes, hintedHead, recovering);
    for (const other of result.stranded) if (!stranded.includes(other)) stranded.push(other);
    if (result.settled) return stranded;
    if (attempt < JUDGE_ATTEMPTS)
      log(
        `PR #${String(number)}: judging again, attempt ${String(attempt + 1)} of ${String(JUDGE_ATTEMPTS)}`,
      );
  }
  log(
    `PR #${String(number)} kept moving for ${String(JUDGE_ATTEMPTS)} attempts, so its head stays pending: re-judge it with gh workflow run ai-review.yml -f pr=${String(number)}`,
  );
  return stranded;
}

function main() {
  const repo = process.env['GITHUB_REPOSITORY'] ?? '';
  const context = process.env['COMMIT_STATUS_CONTEXT'] ?? '';
  const eventName = process.env['GITHUB_EVENT_NAME'] ?? '';
  const eventPath = process.env['GITHUB_EVENT_PATH'] ?? '';
  if (!repo || !context || !eventName || !eventPath) {
    log('needs GITHUB_REPOSITORY, COMMIT_STATUS_CONTEXT, GITHUB_EVENT_NAME and GITHUB_EVENT_PATH');
    return 2;
  }
  const pendingText =
    (process.env['AI_REVIEW_PENDING_MINUTES'] ?? '').trim() || String(PENDING_MINUTES);
  if (!/^[0-9]{1,6}$/.test(pendingText)) {
    log(`AI_REVIEW_PENDING_MINUTES is '${pendingText}', not a whole number of minutes`);
    return 2;
  }
  const pendingMinutes = Number(pendingText);
  const event = JSON.parse(readFileSync(eventPath, 'utf8'));
  const server = process.env['GITHUB_SERVER_URL'] ?? 'https://github.com';
  const targetUrl = `${server}/${repo}/actions/runs/${process.env['GITHUB_RUN_ID'] ?? ''}`;
  log(
    `event=${eventName} action=${String(event.action)} repo=${repo} context='${context}' pending-for-at-most=${String(pendingMinutes)}min`,
  );
  try {
    const found = prNumbersFromEvent(eventName, event, process.env['PR_NUMBER'] ?? '');
    if (found.note) log(found.note);
    let numbers = found.numbers;
    if (found.lookupHead) {
      numbers = (ghApi(`repos/${repo}/commits/${found.lookupHead}/pulls`) ?? [])
        .filter((p) => p.state === 'open')
        .map((p) => p.number);
      log(
        `CodeRabbit check run on ${short(found.lookupHead)} names no PR; by its head commit: open PRs ${JSON.stringify(numbers)}`,
      );
    }
    const failed = [];
    const queue = numbers.map((number) => ({
      number,
      hint: eventHead(eventName, event, repo, number),
      recovering: false,
    }));
    const judged = new Set(numbers);
    while (queue.length > 0) {
      const { number, hint, recovering } = queue.shift();
      try {
        const stranded = judgeUntilSettled(
          repo,
          number,
          context,
          targetUrl,
          pendingMinutes,
          hint,
          recovering,
        );
        for (const other of stranded) {
          if (judged.has(other)) continue;
          judged.add(other);
          queue.push({ number: other, hint: null, recovering: true });
        }
      } catch (error) {
        if (!(error instanceof ApiFailed)) throw error;
        log(
          `PR #${String(number)}: an API call failed, so its status is left pending (or missing, if posting pending failed): ${error.message}`,
        );
        failed.push(number);
      }
    }
    if (failed.length > 0) {
      log(
        `${String(failed.length)} of ${String(judged.size)} PR(s) not judged (${failed.map((n) => `#${String(n)}`).join(', ')}); dispatch each again once the API answers`,
      );
      return 1;
    }
  } catch (error) {
    if (error instanceof BadInput) {
      log(error.message);
      return 2;
    }
    if (error instanceof ApiFailed) {
      log(
        `an API call failed, so the status is left pending (or missing, if posting pending failed): ${error.message}`,
      );
      return 1;
    }
    throw error;
  }
  return 0;
}

process.exit(main());
