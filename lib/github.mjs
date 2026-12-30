import { execFileSync } from 'node:child_process';
import { SWITCH } from './evidence.mjs';
import { holdsForm, policy } from './form.mjs';

const PAGE = 100;
const TRIES = 3;
const CALL_TIMEOUT_MS = 60_000;
const RETRY_MS = Number(process.env['GH_RETRY_MS'] ?? 2000);
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export class ApiFailed extends Error {
  constructor(message, { absent = false, refused = false, said = message, status = null } = {}) {
    super(message);
    this.absent = absent;
    this.refused = refused;
    this.said = said;
    this.status = status;
  }
}

const json = (out) => JSON.parse(out.toString('utf8') || 'null');
const bytes = (out) => out;

function gh(args, input, read = json) {
  try {
    const out = execFileSync('gh', args, {
      input: input ?? '',
      maxBuffer: MAX_OUTPUT_BYTES,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: CALL_TIMEOUT_MS,
    });
    return read(out);
  } catch (error) {
    const said = String(error.stderr ?? '').trim() || error.message;
    throw new ApiFailed(`gh ${args.slice(0, 4).join(' ')} failed: ${said.slice(0, 300)}`, {
      absent: said.includes('(HTTP 404)'),
      refused: said.includes('(HTTP 403)'),
      said: said.split('\n')[0].replace(/^gh: /, ''),
    });
  }
}

function untilItWorks(args, input, { read, enough = () => false } = {}) {
  for (let attempt = 1; ; attempt++)
    try {
      return gh(args, input, read);
    } catch (error) {
      if (attempt === TRIES || enough(error)) throw error;
      console.error(`dewidebug github: attempt ${String(attempt)} of ${String(TRIES)}: ${error.message}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
}

export function get(path) {
  return untilItWorks(['api', path]);
}

export function getUnlessRefused(path) {
  return untilItWorks(['api', path], '', { enough: (error) => error.absent || error.refused });
}

export function graphql(query, variables) {
  return untilItWorks(['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables })).data;
}

export function download(path) {
  return untilItWorks(['api', path], '', { read: bytes });
}

function isThere(path) {
  try {
    untilItWorks(['api', path], '', { enough: (error) => error.absent });
    return true;
  } catch (error) {
    if (error.absent) return false;
    throw error;
  }
}

const posting = (path, method = 'POST') => ['api', '-X', method, path, '--input', '-'];

export function postOnce(path, body) {
  return gh(posting(path), JSON.stringify(body));
}

export function postUntilItWorks(path, body) {
  return untilItWorks(posting(path), JSON.stringify(body));
}

export function changeIfThere(path, body) {
  try {
    untilItWorks(posting(path, 'PATCH'), JSON.stringify(body), { enough: (error) => error.absent || error.refused });
    return true;
  } catch (error) {
    if (error.absent || error.refused) return false;
    throw error;
  }
}

export function pages(path, key) {
  const items = [];
  for (let page = 1; ; page++) {
    const answer = get(`${path}${path.includes('?') ? '&' : '?'}per_page=${String(PAGE)}&page=${String(page)}`);
    const batch = key ? answer[key] : answer;
    items.push(...batch);
    if (batch.length < PAGE) return items;
  }
}

const THREADS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved comments(first: 1) { nodes { url body author { __typename login } } } }
      }
    }
  }
}`;

function reviewThreads(repo, number) {
  const [owner, name] = repo.split('/');
  const threads = [];
  let after = null;
  do {
    const page = graphql(THREADS, { owner, name, number, after })?.repository?.pullRequest?.reviewThreads;
    if (!page) throw new ApiFailed('reading the review threads answered without any threads');
    threads.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return threads;
}

export function sharingHead(repo, sha) {
  return pages(`repos/${repo}/commits/${sha}/pulls`);
}

function versionsOfTheTool() {
  const { repo, branch } = policy.tool;
  try {
    return get(`repos/${repo}/activity?ref=refs/heads/${branch}&per_page=${String(PAGE)}`)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .map(({ after, timestamp }, index, pushes) => ({ commit: after, since: timestamp, until: pushes[index - 1]?.timestamp }));
  } catch (error) {
    throw new ApiFailed(error.message, { status: '❌ Could not read which review-pr was the newest, so no review counts. Run this again: see Details' });
  }
}

export function readPullRequest(repo, number) {
  const path = `repos/${repo}/pulls/${String(number)}`;
  const pr = get(path);
  const reviews = pages(`${path}/reviews`);
  return {
    pr,
    commits: pages(`${path}/commits`),
    reviews,
    tools: reviews.some(({ body }) => holdsForm(body) || holdsForm(body, 'evidence')) ? versionsOfTheTool() : [],
    comments: pages(`repos/${repo}/issues/${String(number)}/comments`),
    threads: reviewThreads(repo, number),
    onHead: sharingHead(repo, pr.head.sha),
    evidence: isThere(`repos/${repo}/contents/${SWITCH}?ref=${encodeURIComponent(pr.base.ref)}`),
  };
}
