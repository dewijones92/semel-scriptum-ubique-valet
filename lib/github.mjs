import { execFileSync } from 'node:child_process';

const PAGE = 100;
const TRIES = 3;
const CALL_TIMEOUT_MS = 60_000;
const RETRY_MS = Number(process.env['GH_RETRY_MS'] ?? 2000);
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export class ApiFailed extends Error {}

function gh(args, input) {
  try {
    const out = execFileSync('gh', args, {
      encoding: 'utf8',
      input: input ?? '',
      maxBuffer: MAX_OUTPUT_BYTES,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: CALL_TIMEOUT_MS,
    });
    return JSON.parse(out || 'null');
  } catch (error) {
    throw new ApiFailed(`gh ${args.slice(0, 4).join(' ')} failed: ${String(error.stderr || error.message).trim().slice(0, 300)}`);
  }
}

function untilItWorks(args, input) {
  for (let attempt = 1; ; attempt++)
    try {
      return gh(args, input);
    } catch (error) {
      if (attempt === TRIES) throw error;
      console.error(`dewidebug github: attempt ${String(attempt)} of ${String(TRIES)}: ${error.message}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
}

export function get(path) {
  return untilItWorks(['api', path]);
}

const posting = (path) => ['api', '-X', 'POST', path, '--input', '-'];

export function postOnce(path, body) {
  return gh(posting(path), JSON.stringify(body));
}

export function postUntilItWorks(path, body) {
  return untilItWorks(posting(path), JSON.stringify(body));
}

export function pages(path) {
  const items = [];
  for (let page = 1; ; page++) {
    const batch = get(`${path}${path.includes('?') ? '&' : '?'}per_page=${String(PAGE)}&page=${String(page)}`);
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
  };
}
