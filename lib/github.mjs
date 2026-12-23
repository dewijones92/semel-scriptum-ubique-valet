import { execFileSync } from 'node:child_process';
import { SWITCH } from './evidence.mjs';

const PAGE = 100;
const TRIES = 3;
const CALL_TIMEOUT_MS = 60_000;
const RETRY_MS = Number(process.env['GH_RETRY_MS'] ?? 2000);
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export class ApiFailed extends Error {}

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
    throw new ApiFailed(`gh ${args.slice(0, 4).join(' ')} failed: ${said.slice(0, 300)}`, { cause: said.includes('(HTTP 404)') ? 'absent' : undefined });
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

export function download(path) {
  return untilItWorks(['api', path], '', { read: bytes });
}

function isThere(path) {
  const absent = (error) => error.cause === 'absent';
  try {
    untilItWorks(['api', path], '', { enough: absent });
    return true;
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}

const posting =(path) => ['api', '-X', 'POST', path, '--input', '-'];

export function postOnce(path, body) {
  return gh(posting(path), JSON.stringify(body));
}

export function postUntilItWorks(path, body) {
  return untilItWorks(posting(path), JSON.stringify(body));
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
    const answer = untilItWorks(['api', 'graphql', '--input', '-'], JSON.stringify({ query: THREADS, variables: { owner, name, number, after } }));
    const page = answer.data?.repository?.pullRequest?.reviewThreads;
    if (!page) throw new ApiFailed('reading the review threads answered without any threads');
    threads.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return threads;
}

export function sharingHead(repo, sha) {
  return pages(`repos/${repo}/commits/${sha}/pulls`);
}

export function readPullRequest(repo, number) {
  const path = `repos/${repo}/pulls/${String(number)}`;
  const pr = get(path);
  return {
    pr,
    commits: pages(`${path}/commits`),
    reviews: pages(`${path}/reviews`),
    comments: pages(`repos/${repo}/issues/${String(number)}/comments`),
    threads: reviewThreads(repo, number),
    onHead: sharingHead(repo, pr.head.sha),
    evidence: isThere(`repos/${repo}/contents/${SWITCH}?ref=${encodeURIComponent(pr.base.ref)}`),
  };
}
