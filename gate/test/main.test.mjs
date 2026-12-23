import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encode, newRecord } from '../../lib/form.mjs';

const root = new URL('../../', import.meta.url).pathname;
const REPO = 'owner/repo';
const HEAD = 'a'.repeat(40);

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const input = readFileSync(0, 'utf8');
const answers = JSON.parse(readFileSync(process.env.FAKE_GH_ANSWERS, 'utf8'));
const path = args.find((arg) => arg.startsWith('repos/') || arg === 'graphql').split('?')[0];
if (args.includes('POST')) {
  appendFileSync(process.env.FAKE_GH_POSTED, JSON.stringify({ path, ...JSON.parse(input) }) + '\\n');
  console.log('{}');
} else if (path in answers) console.log(JSON.stringify(answers[path]));
else {
  console.error('HTTP 502');
  process.exit(1);
}
`;

function gate({ event = { pull_request: { number: 7, head: { sha: HEAD, repo: { full_name: REPO } } } }, number = '', pr = {}, reviews = [], missing = [] } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'gate-'));
  writeFileSync(join(folder, 'gh'), FAKE_GH);
  chmodSync(join(folder, 'gh'), 0o755);
  const at = `repos/${REPO}/pulls/7`;
  const answers = {
    [at]: { number: 7, state: 'open', commits: 1, user: { login: 'dewijones92' }, base: { ref: 'main' }, head: { sha: HEAD, repo: { full_name: REPO } }, ...pr },
    [`${at}/commits`]: [{ sha: HEAD }],
    [`${at}/reviews`]: reviews,
    [`repos/${REPO}/issues/7/comments`]: [],
    [`repos/${REPO}/commits/${HEAD}/pulls`]: [{ number: 7, state: 'open', head: { sha: HEAD } }],
    graphql: { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } },
  };
  for (const path of missing) delete answers[path];
  const file = (name, content) => (writeFileSync(join(folder, name), content), join(folder, name));
  const posted = join(folder, 'posted');
  const result = spawnSync(process.execPath, [join(root, 'gate/main.mjs')], {
    encoding: 'utf8',
    env: {
      PATH: `${folder}:${process.env.PATH}`,
      FAKE_GH_ANSWERS: file('answers.json', JSON.stringify(answers)),
      FAKE_GH_POSTED: posted,
      GH_RETRY_MS: '1',
      GITHUB_REPOSITORY: REPO,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: file('event.json', JSON.stringify(event)),
      GITHUB_RUN_ID: '1',
      GITHUB_STEP_SUMMARY: join(folder, 'summary'),
      COMMIT_STATUS_CONTEXT: 'AI review',
      PR_NUMBER: number,
    },
  });
  const statuses = existsSync(posted) ? readFileSync(posted, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  return { ...result, statuses, summary: existsSync(join(folder, 'summary')) ? readFileSync(join(folder, 'summary'), 'utf8') : '' };
}

const sound = {
  id: 1,
  author_association: 'OWNER',
  submitted_at: '2026-12-23T10:00:00Z',
  html_url: 'https://example.test/1',
  commit_id: HEAD,
  body: encode(newRecord({ number: 7, head: { sha: HEAD }, base: { ref: 'main' } }, 'claude', { summary: 'The change is sound.', findings: [], earlier: [] })),
};

describe('the gate sets one status on the newest commit', () => {
  it('says what to run when there is no review', () => {
    const { statuses, status, summary } = gate();
    expect(status).toBe(0);
    expect(statuses).toMatchObject([
      { path: `repos/${REPO}/statuses/${HEAD}`, state: 'failure', context: 'AI review', description: '❌ No review of aaaaaaa yet. Run: review-pr 7' },
    ]);
    expect(summary).toContain('review-pr 7');
  });

  it('passes a sound review, from each kind of event', () => {
    const events = [{ event: { pull_request: { number: 7 } } }, { event: { issue: { number: 7, pull_request: {} } } }, { event: {}, number: '7' }];
    for (const one of events) expect(gate({ ...one, reviews: [sound] }).statuses).toMatchObject([{ state: 'success' }]);
  });

  it('never leaves an old pass standing when something cannot be read', () => {
    for (const missing of [`repos/${REPO}/pulls/7`, `repos/${REPO}/pulls/7/reviews`, `repos/${REPO}/issues/7/comments`, 'graphql']) {
      const { statuses, status } = gate({ reviews: [sound], missing: [missing] });
      expect(status).toBe(1);
      expect(statuses).toMatchObject([{ state: 'error' }]);
    }
  });

  it('sets nothing on a closed pull request, a fork, or an event without a number', () => {
    expect(gate({ pr: { state: 'closed' } })).toMatchObject({ status: 0, statuses: [] });
    expect(gate({ pr: { head: { sha: HEAD, repo: { full_name: 'x/fork' } } } })).toMatchObject({ status: 0, statuses: [] });
    expect(gate({ event: {} })).toMatchObject({ status: 1, statuses: [] });
  });
});
