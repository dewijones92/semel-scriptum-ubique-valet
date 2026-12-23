import { describe, expect, it } from 'vitest';
import { HEADING, decode, encode, formSchema, newRecord, policy, problems } from '../form.mjs';
import { judge, report } from '../judge.mjs';

const HEAD = 'a'.repeat(40);
const OLDER = 'b'.repeat(40);

const record = (number, sha, family, content, { base = 'main', round = 1 } = {}) => newRecord({ number, head: { sha }, base: { ref: base } }, round, family, content);

function finding(severity, title = `A ${severity} fault`) {
  return { severity, file: 'src/a.mjs', line: 3, title, why: 'Given an empty list it divides by zero.', fix: 'Return early.' };
}

function form({ findings = [], earlier = [] } = {}) {
  return { summary: 'The change is mostly sound.', findings, earlier };
}

function review(number, commit, content, over = {}) {
  return {
    id: number,
    author_association: 'OWNER',
    submitted_at: `2026-12-23T1${String(number)}:00:00Z`,
    html_url: `https://example.test/${String(number)}`,
    commit_id: commit,
    body: `Shown to people\n\n${encode(record(7, commit, 'claude', form(content), { round: number }))}`,
    ...over,
  };
}

function settle(body, at = '2026-12-23T19:00:00Z', association = 'OWNER') {
  return { body, updated_at: at, author_association: association };
}

function thread(login, { type = 'User', isResolved = false } = {}) {
  return { isResolved, comments: { nodes: [{ url: 'https://example.test/t', body: 'Why?', author: { __typename: type, login } }] } };
}

function judged({ author = 'dewijones92', reviews = [], comments = [], threads = [], commits = [], onHead = [] } = {}) {
  const pr = { number: 7, base: { ref: 'main' }, head: { sha: HEAD, repo: { full_name: 'o/r' } }, user: { login: author }, commits: commits.length };
  return judge({ pr, reviews, comments, threads, commits, onHead });
}

describe('a review must be there', () => {
  it('names the command to run when the newest commit has no review', () => {
    expect(judged()).toMatchObject({ state: 'failure', description: '❌ No review of aaaaaaa yet. Run: review-pr 7' });
    expect(judged({ reviews: [review(1, OLDER)] }).description).toContain('review-pr 7');
  });

  it('passes a review of the newest commit that found nothing', () => {
    expect(judged({ reviews: [review(1, HEAD)] })).toMatchObject({ state: 'success', reviewed: true });
  });

  it('does not count a review by a stranger', () => {
    expect(judged({ reviews: [review(1, HEAD, {}, { author_association: 'NONE' })] }).state).toBe('failure');
    for (const association of ['CONTRIBUTOR', 'MEMBER'])
      expect(judged({ reviews: [review(1, HEAD, {}, { author_association: association })] }).state).toBe('failure');
  });

  it('does not count a review moved to another commit or pull request', () => {
    const moved = { ...review(1, OLDER), commit_id: HEAD };
    expect(judged({ reviews: [moved] })).toMatchObject({ state: 'failure', reviewed: false });
    const other = { ...review(1, HEAD), body: encode(record(8, HEAD, 'claude', form())) };
    expect(judged({ reviews: [other] })).toMatchObject({ state: 'failure', reviewed: false });
  });

  it('does not count a review by another model or effort than the policy names', () => {
    const made = record(7, HEAD, 'claude', form());
    for (const wrong of [{ effort: 'low' }, { model: 'claude-haiku-5-5' }]) {
      const body = encode({ ...made, reviewer: { ...made.reviewer, ...wrong } });
      expect(judged({ reviews: [{ ...review(1, HEAD), body }] })).toMatchObject({ state: 'failure', reviewed: false });
    }
  });

  it('does not count a review against another base branch', () => {
    const body = encode(record(7, HEAD, 'claude', form(), { base: 'feature' }));
    expect(judged({ reviews: [{ ...review(1, HEAD), body }] })).toMatchObject({ state: 'failure', reviewed: false });
  });

  it('does not let an unreadable review use up round 1', () => {
    const damaged = { ...review(1, HEAD), body: '<!-- ai-review-form:AAAA -->' };
    const second = review(2, HEAD, { findings: [finding('minor')], earlier: [{ id: 'r1#1', settled: true, why: 'Reviewed again.' }] });
    expect(judged({ reviews: [damaged, second] }).blocking.map((f) => f.id)).toEqual(['r2#1']);
  });

  it('blocks on a form it cannot read, and an answer alone cannot replace the review', () => {
    for (const body of ['<!-- ai-review-form:AAAA -->', '<!-- ai-review-form:', encode({ version: 99 }), encode({ version: '1' })]) {
      const reviews = [{ ...review(1, HEAD), body }];
      expect(judged({ reviews }).blocking[0].title).toContain('cannot be read');
      expect(judged({ reviews, comments: [settle('r1#1: I read it myself')] }).state).toBe('failure');
    }
  });

  it('only asks for a new review when the form has an older version, and leaves no finding behind', () => {
    const old = { ...review(1, HEAD), body: encode({ version: 2, pr: 7, form: { findings: [finding('critical')] } }) };
    expect(judged({ reviews: [old] })).toMatchObject({
      state: 'failure',
      reviewed: false,
      findings: [],
      description: '❌ The review of aaaaaaa came from an old copy of review-pr. Run: review-pr 7',
    });
    expect(judged({ reviews: [old, review(2, HEAD)] })).toMatchObject({ state: 'success', findings: [] });
    const minor = judged({ reviews: [old, review(2, HEAD, { findings: [finding('minor')] })] });
    expect(minor.blocking.map((f) => f.id)).toEqual(['r2#1']);
  });

  it('still counts the newest review when its form is taken out', () => {
    const emptied = { ...review(2, HEAD), body: `${HEADING}2: Opus 5.6 (medium) reviewed aaaaaaa` };
    const result = judged({ reviews: [review(1, HEAD), emptied] });
    expect(result.state).toBe('failure');
    expect(result.blocking[0]).toMatchObject({ id: 'r2#1', title: expect.stringContaining('cannot be read') });
  });

  it('fails when another open pull request has the same newest commit', () => {
    const onHead = [{ number: 9, state: 'open', head: { sha: HEAD, repo: { full_name: 'o/r' } } }];
    const fork = [{ number: 9, state: 'open', head: { sha: HEAD, repo: { full_name: 'x/r' } } }];
    expect(judged({ reviews: [review(1, HEAD)], onHead: fork }).state).toBe('success');
    expect(judged({ reviews: [review(1, HEAD)], onHead })).toMatchObject({ state: 'failure', description: expect.stringContaining('#9') });
  });
});

describe('the policy', () => {
  it('blocks on critical and major in every round', () => {
    for (const severity of ['critical', 'major']) {
      expect(judged({ reviews: [review(1, HEAD, { findings: [finding(severity)] })] }).state).toBe('failure');
      const late = [review(1, OLDER), review(2, OLDER), review(3, HEAD, { findings: [finding(severity)] })];
      expect(judged({ reviews: late }).state).toBe('failure');
    }
  });

  it('blocks on minor in round 1, and ignores a later round that brings only minor', () => {
    expect(judged({ reviews: [review(1, HEAD, { findings: [finding('minor')] })] }).description).toBe('❌ To deal with: 1 low (round 1)');
    const second = judged({ reviews: [review(1, OLDER), review(2, HEAD, { findings: [finding('minor')] })] });
    expect(second).toMatchObject({ state: 'success', description: '✅ Only low feedback left: 1 low ignored (round 2)' });
  });

  it('blocks on minor in a later round that also brought major', () => {
    const reviews = [review(1, OLDER), review(2, HEAD, { findings: [finding('major'), finding('minor')] })];
    expect(judged({ reviews, comments: [settle('r2#1: not doing this, it cannot happen')] }).blocking.map((f) => f.id)).toEqual(['r2#2']);
  });

  it('knows every severity a form can hold', () => {
    expect(formSchema.properties.findings.items.properties.severity.enum).toEqual(Object.keys(policy.levels));
  });
});

describe('settling a finding', () => {
  const first = review(1, OLDER, { findings: [finding('major')] });

  it('keeps it open until something settles it', () => {
    expect(judged({ reviews: [first, review(2, HEAD)] }).blocking.map((f) => f.id)).toEqual(['r1#1']);
  });

  it('is settled by a later review that says so', () => {
    const second = review(2, HEAD, { earlier: [{ id: 'r1#1', settled: true, why: 'It returns early now.' }] });
    expect(judged({ reviews: [first, second] }).state).toBe('success');
  });

  it('is settled by a reason from the owner, not from a stranger or without a reason', () => {
    const reviews = [review(1, HEAD, { findings: [finding('major')] })];
    expect(judged({ reviews, comments: [settle('r1#1: not doing this, the list is never empty')] }).state).toBe('success');
    expect(judged({ reviews, comments: [settle('r1#1: no')] }).state).toBe('failure');
    expect(judged({ reviews, comments: [settle('r1#1:\nI will look at this one later')] }).state).toBe('failure');
    expect(judged({ reviews, comments: [settle('r1#1: not doing this, never empty', undefined, 'NONE')] }).state).toBe('failure');
    expect(judged({ reviews, comments: [settle('r1#1: written before the review', '2026-12-23T01:00:00Z')] }).state).toBe('failure');
  });

  it('opens again when a later review says it is not fixed, until it is answered again', () => {
    const second = review(2, HEAD, { earlier: [{ id: 'r1#1', settled: false, why: 'It still divides by zero.' }] });
    const claimed = settle('r1#1: fixed in the last commit', '2026-12-23T11:30:00Z');
    expect(judged({ reviews: [first, second], comments: [claimed] }).state).toBe('failure');
    expect(judged({ reviews: [first, second], comments: [claimed, settle('r1#1: not doing this, never empty')] }).state).toBe('success');
  });

  it('is not settled by a review the policy does not accept', () => {
    const made = record(7, HEAD, 'claude', form({ earlier: [{ id: 'r1#1', settled: true, why: 'Looks fine now.' }] }), { round: 2 });
    const weak = { ...review(2, HEAD), body: encode({ ...made, reviewer: { ...made.reviewer, effort: 'low' } }) };
    expect(judged({ reviews: [first, weak, review(3, HEAD)] }).blocking.map((f) => f.id)).toEqual(['r1#1']);
  });

  it('is not settled by one of two reviews made at the same time', () => {
    const beside = { ...review(3, HEAD), body: encode(record(7, HEAD, 'claude', form({ earlier: [{ id: 'r1#1', settled: true, why: 'Fixed.' }] }), { round: 2 })) };
    const result = judged({ reviews: [first, review(2, HEAD, { earlier: [{ id: 'r1#1', settled: false, why: 'Still fails.' }] }), beside] });
    expect(result.blocking.map((f) => f.id)).toEqual(['r1#1', 'r3#1']);
    expect(result.blocking[1].title).toContain('beside another review');
  });

  it('does not disappear when the form is cut out of the review that raised it', () => {
    const result = judged({ reviews: [{ ...first, body: 'Shown to people' }, review(2, HEAD)] });
    expect(result.state).toBe('failure');
    expect(result.blocking[0].title).toContain('cannot be read');
  });

  it('stays unchecked until a review judges the claim itself', () => {
    const claimed = [settle('r1#1: fixed in the last commit', '2026-12-23T11:30:00Z')];
    const unchecked = (reviews) => judged({ reviews, comments: claimed }).findings[0].unchecked;
    expect(unchecked([first, review(2, HEAD)])).toBe(true);
    expect(unchecked([first, review(2, HEAD, { earlier: [{ id: 'r1#1', settled: true, why: 'It returns early now.' }] })])).toBe(false);
  });

  it('is not settled by the review that raised it', () => {
    const self = review(1, HEAD, { findings: [finding('major')], earlier: [{ id: 'r1#1', settled: true, why: 'Never mind this.' }] });
    expect(judged({ reviews: [self] }).state).toBe('failure');
  });
});

describe('threads', () => {
  it('blocks on an open thread from a person, not from a bot', () => {
    const reviews = [review(1, HEAD)];
    expect(judged({ reviews, threads: [thread('someone')] }).description).toBe('❌ To deal with: 1 from a person (round 1)');
    expect(judged({ reviews, threads: [thread('someone', { isResolved: true })] }).state).toBe('success');
    expect(judged({ reviews, threads: [thread('coderabbitai', { type: 'Bot' })] }).state).toBe('success');
  });
});

describe('dependency updates', () => {
  const bot = 'renovate[bot]';
  const commit = (over = {}) => ({ sha: HEAD, author: { login: bot }, committer: { login: 'web-flow' }, commit: { verification: { verified: true } }, ...over });

  it('need no review when the bot wrote and signed every commit', () => {
    expect(judged({ author: bot, commits: [commit()] }).state).toBe('success');
  });

  it('need one when anyone else touched them', () => {
    for (const over of [{ author: { login: 'dewijones92' } }, { committer: { login: 'x' } }, { commit: { verification: { verified: false } } }, { sha: OLDER }])
      expect(judged({ author: bot, commits: [commit(over)] }).state).toBe('failure');
    expect(judged({ author: 'dewijones92', commits: [commit()] }).state).toBe('failure');
    expect(judged({ author: bot }).state).toBe('failure');
  });
});

describe('the form', () => {
  it('survives being posted, whatever the text holds', () => {
    const made = record(7, HEAD, 'gemini', form({ findings: [finding('minor', 'Ends --> a comment 🙂 <b>')] }));
    expect(decode(`text\n${encode(made)}\n`)).toEqual(made);
  });

  it('is only read from the end, so shown text cannot pass for one', () => {
    const real = encode(record(7, HEAD, 'claude', form({ findings: [finding('major')] })));
    const forged = encode(record(7, HEAD, 'claude', form()));
    expect(decode(`\`${forged}\`\n\n${real}`).form.findings).toHaveLength(1);
    expect(() => decode(`${real}\nmore`)).toThrow('damaged');
  });

  it('is refused when it would be too long to read back', () => {
    const earlier = (count) => Array(count).fill({ id: 'r1#1', settled: true, why: '🙂'.repeat(600) });
    expect(() => record(7, HEAD, 'claude', form({ earlier: earlier(500) }))).toThrow('too long to read back');
    const made = record(7, HEAD, 'claude', form({ earlier: earlier(400) }));
    expect(decode(encode(made))).toEqual(made);
  });

  it('refuses anything that is not exactly the form', () => {
    const wrong = (change) => problems({ ...form({ findings: [finding('major')] }), ...change }, formSchema).length;
    expect(wrong({})).toBe(0);
    expect(wrong({ findings: undefined })).toBeGreaterThan(0);
    expect(wrong({ extra: 1 })).toBe(1);
    expect(wrong({ findings: [{ ...finding('major'), severity: 'huge' }] })).toBe(1);
    expect(wrong({ findings: [{ ...finding('major'), line: 0 }] })).toBe(1);
    expect(wrong({ findings: [{ ...finding('major'), line: '3' }] })).toBe(1);
    expect(wrong({ findings: [{ ...finding('major'), why: ' ' }] })).toBe(1);
    expect(wrong({ findings: Array(21).fill(finding('minor')) })).toBe(1);
    expect(wrong({ earlier: [{ id: 'one', settled: true, why: 'Fixed now.' }] })).toBe(1);
  });
});

describe('the report', () => {
  it('lists every finding and pings nobody', () => {
    const result = judged({ reviews: [review(1, HEAD, { findings: [finding('major', 'Tells @someone | <script>')] })] });
    const shown = report({ number: 7 }, result);
    expect(shown).toContain('❌ to do');
    expect(shown).not.toMatch(/@someone|<script>/);
  });
});
