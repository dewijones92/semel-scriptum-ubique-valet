import { execFileSync } from 'node:child_process';

const PAGE = 100;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export class ApiFailed extends Error {}

function gh(args, input) {
  try {
    const out = execFileSync('gh', args, {
      encoding: 'utf8',
      input: input ?? '',
      maxBuffer: MAX_OUTPUT_BYTES,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return JSON.parse(out || 'null');
  } catch (error) {
    throw new ApiFailed(`gh ${args.slice(0, 4).join(' ')} failed: ${String(error.stderr || error.message).trim().slice(0, 300)}`);
  }
}

export function get(path) {
  return gh(['api', path]);
}

export function post(path, body) {
  return gh(['api', '-X', 'POST', path, '--input', '-'], JSON.stringify(body));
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
    const answer = gh(['api', 'graphql', '--input', '-'], JSON.stringify({ query: THREADS, variables: { owner, name, number, after } }));
    const page = answer.data?.repository?.pullRequest?.reviewThreads;
    if (!page) throw new ApiFailed('reading the review threads answered without any threads');
    threads.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return threads;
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
    onHead: pages(`repos/${repo}/commits/${pr.head.sha}/pulls`),
  };
}
