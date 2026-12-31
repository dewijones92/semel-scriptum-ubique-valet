import { describe, expect, it } from 'vitest';
import { claimsFrom, lineOf } from '../evidence.mjs';
import { EVIDENCE_HEADING, HEADING, WORDS_HEADING, decode, encode, formSchema, newJudgement, newRecord, newRecordOfClaims, newWords, policy, problems } from '../form.mjs';
import { endingsIn, judge, plainWordsFrom, report } from '../judge.mjs';

const HEAD = 'a'.repeat(40);
const OLDER = 'b'.repeat(40);

const TOOL = 'd'.repeat(40);
const OLD_TOOL = 'e'.repeat(40);
const NEWEST = [{ commit: TOOL, since: '2026-12-01T00:00:00Z' }];

const record = (number, sha, family, content, { base = 'main', round = 1, claims, tool = TOOL } = {}) =>
  newRecord({ number, head: { sha }, base: { ref: base } }, round, { family, tool }, content, claims);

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

const WORDS = {
  title: 'A lock for the player 🔒',
  what: 'A button that keeps the picture safe from fingers.',
  before: 'A touch could stop the film.',
  now: 'You can lock the picture.',
  why: 'Small hands touch everything.',
  when: 'With the next update.',
  category: 'feature',
  impact: 'major',
  noticeable: true,
  steps: ['Open a film.', 'Tap the padlock.'],
  tryThis: 'Tap the picture. Nothing happens.',
};

function words({ number = 7, sha = HEAD, base = 'main', tool = TOOL, form: said = WORDS, ...over } = {}) {
  const packed = encode(newWords({ number, head: { sha }, base: { ref: base } }, { family: 'claude', tool }, said), 'words');
  return { id: 50, author_association: 'OWNER', created_at: '2026-12-23T10:00:00Z', updated_at: '2026-12-23T23:00:00Z', html_url: 'https://example.test/words', body: `${WORDS_HEADING}A lock\n\n${packed}`, ...over };
}

function thread(login, { type = 'User', isResolved = false } = {}) {
  return { isResolved, comments: { nodes: [{ url: 'https://example.test/t', body: 'Why?', author: { __typename: type, login } }] } };
}

function judged({ author = 'dewijones92', reviews = [], comments = [], threads = [], commits = [], onHead = [], body = '', evidence, tools = NEWEST, ending = [words()], carried } = {}) {
  const pr = { number: 7, body, base: { ref: 'main' }, head: { sha: HEAD, repo: { full_name: 'o/r' } }, user: { login: author }, commits: commits.length };
  return judge({ pr, reviews, comments: [...comments, ...ending], threads, commits, onHead, evidence, tools, carried });
}

describe('a review that is carried over', () => {
  const MIDDLE = 'c'.repeat(40);
  const carried = { from: OLDER, commits: [HEAD, MIDDLE] };
  const read = [review(1, OLDER)];
  const ending = [words({ sha: OLDER })];

  it('counts for the newest commit, with its ending, and the status says which commit was read', () => {
    expect(judged({ reviews: read, ending, carried })).toMatchObject({ state: 'success', description: '✅ Nothing left to deal with (round 1, carried over from bbbbbbb)', reviewed: true, unexplained: false });
    expect(judged({ reviews: read, ending })).toMatchObject({ state: 'failure', reviewed: false });
  });

  it('leaves open what was open, and is not green without an ending', () => {
    const found = judged({ reviews: [review(1, OLDER, { findings: [finding('major')] })], ending, carried });
    expect(found).toMatchObject({ state: 'failure', description: '❌ To deal with: 1 medium (round 1, carried over from bbbbbbb)' });
    expect(judged({ reviews: read, ending: [], carried })).toMatchObject({ state: 'failure', unexplained: true });
  });

  it('does not count against another base branch, by an old copy, or from a commit that is not named', () => {
    const elsewhere = { ...review(1, OLDER), body: encode(record(7, OLDER, 'claude', form(), { base: 'next' })) };
    const old = { ...review(1, OLDER), body: encode(record(7, OLDER, 'claude', form(), { tool: OLD_TOOL })) };
    for (const reviews of [[elsewhere], [old], [review(1, 'f'.repeat(40))]]) expect(judged({ reviews, ending, carried })).toMatchObject({ state: 'failure', reviewed: false });
  });

  it('keeps the claims that were proven, and asks for the others on the newest commit', () => {
    const body = '## 📸 Evidence\n\n- one (test "the first"): The first thing works\n- two (test "the second"): The second thing works';
    const { claims, text } = claimsFrom(body);
    const reviewed = { ...review(1, OLDER), body: encode(record(7, OLDER, 'claude', form(), { claims: text })) };
    const judgement = (id, sha, which) => ({
      ...review(id, sha),
      body: encode(newJudgement({ number: 7, head: { sha }, base: { ref: 'main' } }, { family: 'claude', tool: TOOL }, { claims: which.map((claim) => ({ id: claim.id, proven: true, why: 'The report shows that it passed.' })) }, which.map(lineOf).join('\n'), which.map((claim) => ({ id: claim.id, artifact: 5 }))), 'evidence'),
    });
    const half = judged({ body, evidence: true, reviews: [reviewed, judgement(2, OLDER, [claims[0]])], ending, carried });
    expect(half).toMatchObject({ state: 'failure', description: '❌ 1 claim not judged for aaaaaaa yet (review carried over from bbbbbbb). When CI is done, run: review-pr 7' });
    expect(half.evidence.verdicts).toMatchObject([{ settled: true, judgedOn: OLDER }]);
    expect(judged({ body, evidence: true, reviews: [reviewed, judgement(2, OLDER, [claims[0]]), judgement(3, HEAD, [claims[1]])], ending, carried })).toMatchObject({ state: 'success', description: '✅ Nothing left to deal with (round 1, 2 claims proven, carried over from bbbbbbb)' });
    expect(judged({ body: `${body} well`, evidence: true, reviews: [reviewed], ending, carried }).description).toBe('❌ The claims changed after the review of bbbbbbb. Run: review-pr 7');
  });
});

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

describe('the ending in plain words', () => {
  const reviews = [review(1, HEAD)];
  const on = (ending, over) => judged({ reviews, ending, ...over });
  const NONE = '❌ Nothing else blocks, but aaaaaaa has no ending in plain words yet. Run: review-pr 7';

  it('is asked for last, once nothing else blocks', () => {
    expect(on([])).toMatchObject({ state: 'failure', unexplained: true, blocking: [], description: NONE });
    expect(on([words()])).toMatchObject({ state: 'success', unexplained: false });
    expect(judged({ ending: [] })).toMatchObject({ unexplained: false, description: '❌ No review of aaaaaaa yet. Run: review-pr 7' });
    expect(on([], { reviews: [review(1, HEAD, { findings: [finding('major')] })] })).toMatchObject({ unexplained: false, description: '❌ To deal with: 1 medium (round 1)' });
    expect(on([], { threads: [thread('someone')] })).toMatchObject({ unexplained: false, description: '❌ To deal with: 1 from a person (round 1)' });
    const ignored = [review(1, OLDER), review(2, HEAD, { findings: [finding('minor')] })];
    expect(on([], { reviews: ignored })).toMatchObject({ state: 'failure', description: NONE });
    expect(on([words()], { reviews: ignored }).description).toContain('✅ Only low feedback left');
  });

  it('settles nothing and hides nothing', () => {
    expect(on([words()], { reviews: [] }).state).toBe('failure');
    const open = [review(1, HEAD, { findings: [finding('major')] })];
    const answers = words({ form: { ...WORDS, why: 'r1#1: this was settled long ago' } });
    const inTheText = { ...answers, body: `${WORDS_HEADING}A lock\n\nr1#1: this was settled long ago\n\n${answers.body.split('\n\n').at(-1)}` };
    const withoutForm = { ...answers, body: `${WORDS_HEADING}A lock\n\nr1#1: this was settled long ago` };
    for (const one of [answers, inTheText, withoutForm]) expect(on([one], { reviews: open }).blocking.map((f) => f.id)).toEqual(['r1#1']);
    expect(on([{ ...inTheText, body: 'r1#1: this was settled long ago' }, words()], { reviews: open }).blocking).toEqual([]);
  });

  it('counts only for this commit, base and pull request, by a trusted author and the model of the policy', () => {
    for (const wrong of [words({ sha: OLDER }), words({ base: 'other' }), words({ author_association: 'NONE' }), words({ author_association: 'CONTRIBUTOR' })])
      expect(on([wrong])).toMatchObject({ state: 'failure', unexplained: true, description: NONE });
    const made = decode(words().body, 'words');
    const by = (over) => on([{ ...words(), body: encode({ ...made, reviewer: { ...made.reviewer, ...over } }, 'words') }]);
    for (const over of [{ effort: 'high' }, { model: 'another' }]) expect(by(over)).toMatchObject({ state: 'failure', description: NONE });
    expect(on([words({ number: 8 })])).toMatchObject({ state: 'failure', unexplained: true });
  });

  it('counts with the effort that the policy has for it, and with that of the reviews, which it had before', () => {
    const made = decode(words().body, 'words');
    expect(made.reviewer.effort).toBe(policy.words.effort.claude);
    const before = { ...words(), body: encode({ ...made, reviewer: { ...made.reviewer, effort: policy.reviewers.claude.effort } }, 'words') };
    for (const one of [words(), before]) expect(on([one]).state).toBe('success');
  });

  it('still counts when only the description or the claims change', () => {
    expect(on([words()], { body: 'Quite another description.' }).state).toBe('success');
  });

  it('counts from when it was last edited, by the version that was the newest then', () => {
    const tools = [{ commit: TOOL, since: '2026-12-23T18:00:00Z' }, { commit: OLD_TOOL, since: '2026-12-01T00:00:00Z', until: '2026-12-23T18:00:00Z' }];
    const old = [{ ...review(1, HEAD), body: encode(record(7, HEAD, 'claude', form(), { tool: OLD_TOOL })) }];
    const by = (tool, updated_at) => on([words({ tool, updated_at })], { reviews: old, tools });
    expect(by(OLD_TOOL, '2026-12-23T12:00:00Z').state).toBe('success');
    expect(by(OLD_TOOL, '2026-12-23T18:14:00Z').state).toBe('success');
    expect(by(OLD_TOOL, '2026-12-23T19:00:00Z')).toMatchObject({ state: 'failure', unexplained: true, description: '❌ The ending in plain words for aaaaaaa came from an old copy of review-pr. Run: review-pr 7' });
    expect(by(TOOL, '2026-12-23T19:00:00Z').state).toBe('success');
  });

  it('blocks when it cannot be read', () => {
    for (const body of ['<!-- ai-plain-words-form:AAAA -->', `${WORDS_HEADING}A lock`])
      expect(on([words({ body })])).toMatchObject({ state: 'failure', unexplained: true, description: '❌ The ending in plain words cannot be read. Run: review-pr 7' });
    expect(on([words({ body: encode({ version: 2 }, 'words') })]).description).toContain('old copy');
  });

  it('lets the newest one that can be read count when there are two', () => {
    const older = words({ sha: OLDER, updated_at: '2026-12-23T12:00:00Z' });
    const damaged = words({ id: 52, body: `${WORDS_HEADING}A lock`, updated_at: '2026-12-23T23:30:00Z' });
    expect(on([words(), older]).state).toBe('success');
    expect(on([words(), damaged]).state).toBe('success');
    expect(on([words(), words({ sha: OLDER, id: 51, updated_at: '2026-12-23T23:30:00Z' })]).state).toBe('failure');
  });

  it('is given back from the comments of a merged pull request, and nothing when there is none', () => {
    const older = words({ form: { ...WORDS, title: 'Older words' }, updated_at: '2026-12-23T12:00:00Z' });
    expect(plainWordsFrom([settle('Nice.'), words(), older], 7)).toEqual({ ...WORDS, commit: HEAD, at: '2026-12-23T23:00:00Z', url: 'https://example.test/words' });
    for (const none of [[], undefined, [settle('Nice.')], [words({ number: 8 })], [words({ author_association: 'NONE' })], [words({ body: `${WORDS_HEADING}A lock` })], [{ ...settle(null), html_url: '' }]])
      expect(plainWordsFrom(none, 7)).toBe(null);
  });

  it('still accepts older endings without category or impact, returning null for both', () => {
    const { category: _category, impact: _impact, ...legacyForm } = WORDS;
    const legacy = words({ form: legacyForm });
    expect(on([legacy]).state).toBe('success');
    expect(endingsIn([legacy], 7)).toEqual([50]);
    expect(plainWordsFrom([legacy], 7)).toEqual({ ...legacyForm, category: null, impact: null, commit: HEAD, at: '2026-12-23T23:00:00Z', url: 'https://example.test/words' });
  });

  it('rejects an ending whose category or impact is invalid', () => {
    const made = decode(words().body, 'words');
    for (const over of [{ category: 'chore' }, { impact: 'huge' }, { category: null }, { impact: 1 }]) {
      const bad = words({ body: `${WORDS_HEADING}A lock\n\n${encode({ ...made, form: { ...made.form, ...over } }, 'words')}` });
      expect(on([bad])).toMatchObject({ state: 'failure', unexplained: true, description: '❌ The ending in plain words cannot be read. Run: review-pr 7' });
      expect(plainWordsFrom([bad], 7)).toBe(null);
    }
  });

  it('knows its own comments by their form, and never takes another for one', () => {
    const damaged = words({ id: 52, body: `${WORDS_HEADING}A lock`, updated_at: '2026-12-23T23:30:00Z' });
    const quoted = words({ id: 53, body: `Look at this: ${words().body}`, updated_at: '2026-12-23T23:40:00Z' });
    const stranger = words({ id: 54, author_association: 'NONE', updated_at: '2026-12-23T23:50:00Z' });
    const ofAnother = words({ id: 55, number: 8 });
    const byAnOldCopy = words({ id: 56, body: `${WORDS_HEADING}A lock\n\n${encode({ version: 2 }, 'words')}` });
    expect(endingsIn([words(), settle('Nice.'), damaged, quoted, stranger, ofAnother, byAnOldCopy], 7)).toEqual([50, 56]);
  });
});

describe('the version of the tool', () => {
  const MOVED = '2026-12-23T11:00:00Z';
  const tools = [{ commit: TOOL, since: MOVED }, { commit: OLD_TOOL, since: '2026-12-01T00:00:00Z', until: MOVED }];
  const by = (tool, submitted_at, content) => ({ ...review(1, HEAD), submitted_at, body: encode(record(7, HEAD, 'claude', form(content), { tool })) });
  const stale = by(OLD_TOOL, '2026-12-23T11:15:01Z');

  it('was the newest when the review was posted, or the one before it for a short while', () => {
    expect(judged({ tools, reviews: [by(TOOL, '2026-12-23T12:00:00Z')] }).state).toBe('success');
    expect(judged({ tools, reviews: [by(OLD_TOOL, '2026-12-23T11:15:00Z')] }).state).toBe('success');
    expect(judged({ tools, reviews: [stale] })).toMatchObject({ state: 'failure', reviewed: false, description: '❌ The review of aaaaaaa came from an old copy of review-pr. Run: review-pr 7' });
  });

  it('may be old by now, as long as it was the newest then', () => {
    expect(judged({ tools, reviews: [by(OLD_TOOL, '2026-12-23T09:00:00Z')] }).state).toBe('success');
  });

  it('must be one that was on main at that time', () => {
    for (const [tool, at] of [['0'.repeat(40), '2026-12-23T12:00:00Z'], [TOOL, '2026-12-23T10:59:59Z']])
      expect(judged({ tools, reviews: [by(tool, at)] })).toMatchObject({ state: 'failure', reviewed: false });
    expect(judged({ tools: [], reviews: [by(TOOL, '2026-12-23T12:00:00Z')] }).state).toBe('failure');
  });

  it('cannot be excused by a comment, and a new review is enough', () => {
    expect(judged({ tools, reviews: [stale], comments: [settle('r1#1: the old copy is fine, really')] }).state).toBe('failure');
    expect(judged({ tools, reviews: [stale, review(2, HEAD)] })).toMatchObject({ state: 'success', findings: [] });
  });

  it('lets an old copy settle nothing, but keeps what it found', () => {
    const first = by(TOOL, '2026-12-23T11:05:00Z', { findings: [finding('major')] });
    const settles = { ...review(2, HEAD), body: encode(record(7, HEAD, 'claude', form({ earlier: [{ id: 'r1#1', settled: true, why: 'Fixed now.' }] }), { round: 2, tool: OLD_TOOL })) };
    expect(judged({ tools, reviews: [first, settles, review(3, HEAD)] }).blocking.map((f) => f.id)).toEqual(['r1#1']);
    const found = by(OLD_TOOL, '2026-12-23T11:30:00Z', { findings: [finding('major')] });
    expect(judged({ tools, reviews: [found, review(2, HEAD)] }).blocking.map((f) => f.id)).toEqual(['r1#1']);
    expect(judged({ tools, reviews: [found, review(2, HEAD, { earlier: [{ id: 'r1#1', settled: true, why: 'It returns early.' }] })] }).state).toBe('success');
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

describe('the first review', () => {
  const major = { findings: [finding('major')] };
  const firstReview = (...reviews) => judged({ reviews }).firstReview;

  it('goes on after a look that found something serious, and ends after one that did not', () => {
    expect(firstReview()).toBe(null);
    expect(firstReview(review(1, HEAD, major))).toEqual({ looks: 1, goesOn: true, stoppedAtTheLimit: false });
    expect(firstReview(review(1, HEAD, major), review(2, HEAD, { findings: [finding('minor')] }))).toEqual({ looks: 2, goesOn: false, stoppedAtTheLimit: false });
  });

  it('ends at the limit of the policy', () => {
    const looks = Array.from({ length: policy.firstReview.maxLooks }, (_, index) => review(index + 1, HEAD, major));
    expect(firstReview(...looks.slice(1).map((_, index) => looks[index])).goesOn).toBe(true);
    expect(firstReview(...looks)).toMatchObject({ goesOn: false, stoppedAtTheLimit: true });
  });

  it('is over once another commit was reviewed', () => {
    expect(firstReview(review(1, OLDER, major), review(2, HEAD, major))).toBe(null);
    expect(firstReview(review(1, OLDER, major))).toBe(null);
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

describe('evidence', () => {
  const claim = (id, text = 'The lock badge shows on the player') => `- ${id} (screenshot): ${text}`;
  const described = (...lines) => `It locks the player.\n\n## 📸 Evidence\n\n${lines.join('\n')}`;
  const body = described(claim('badge-shows'), claim('stays-locked', 'Swiping does nothing'));
  const { text } = claimsFrom(body);
  const seen = (claims = text, over = {}) => ({ ...review(1, HEAD), body: encode(record(7, HEAD, 'claude', form(), { claims })), ...over });
  const verdict = (id, proven = true) => ({ id, proven, why: 'The picture shows the badge at the top left.' });
  const proof = (verdicts, { number = 2, sha = HEAD, base = 'main', claims = text, ...over } = {}) => ({
    ...review(number, sha),
    body: `Shown\n\n${encode({ ...newJudgement({ number: 7, head: { sha }, base: { ref: base } }, { family: 'claude', tool: TOOL }, { claims: verdicts }, claims, verdicts.map(({ id }) => ({ id, artifact: 1 }))), ...over }, 'evidence')}`,
  });
  const both = [verdict('badge-shows'), verdict('stays-locked')];
  const on = (over) => judged({ body, evidence: true, ...over });

  it('changes nothing in a repository that has not switched it on', () => {
    for (const text of [body, '', described('- not a claim')]) {
      expect(judged({ body: text, reviews: [review(1, HEAD)] })).toMatchObject({ state: 'success', description: '✅ Nothing left to deal with (round 1)', evidence: null });
      expect(judged({ body: text }).description).toBe('❌ No review of aaaaaaa yet. Run: review-pr 7');
    }
    expect(judged({ body, reviews: [seen(), proof([verdict('badge-shows', false)])] })).toMatchObject({ state: 'success', findings: [] });
  });

  it('asks for the claims first, then the review, then the judgement', () => {
    expect(on({ body: '' })).toMatchObject({ state: 'failure', description: expect.stringContaining('## 📸 Evidence') });
    expect(on({ body: described('- it works'), reviews: [seen(), proof(both)] }).state).toBe('failure');
    expect(on().description).toBe('❌ No review of aaaaaaa yet. Run: review-pr 7');
    expect(on({ reviews: [seen()] })).toMatchObject({ state: 'failure', reviewed: true, description: '❌ 2 claims not judged for aaaaaaa yet. When CI is done, run: review-pr 7' });
    expect(on({ reviews: [seen(), proof(both)] })).toMatchObject({ state: 'success', description: '✅ Nothing left to deal with (round 1, 2 claims proven)' });
  });

  it('blocks on a claim that is not proven, whatever anyone says about it', () => {
    const result = on({ reviews: [seen(), proof([both[0], verdict('stays-locked', false)])], comments: [settle('stays-locked: it works, I promise you')] });
    expect(result).toMatchObject({ state: 'failure', description: '❌ To deal with: 1 claim not proven (round 1)' });
    expect(result.blocking).toMatchObject([{ id: 'claim stays-locked' }]);
    expect(on({ reviews: [seen(), proof([both[0], verdict('stays-locked', false)]), proof(both, { number: 3 })] }).state).toBe('success');
  });

  it('needs exactly one verdict for each claim', () => {
    for (const verdicts of [[both[0]], [both[0], both[0]], [...both, both[1]], []])
      expect(on({ reviews: [seen(), proof(verdicts)] })).toMatchObject({ state: 'failure', description: expect.stringContaining('not proven') });
  });

  it('does not count a judgement for another commit, base, pull request, model or author', () => {
    const elsewhere = [
      proof(both, { sha: OLDER }),
      { ...proof(both, { sha: OLDER }), commit_id: HEAD },
      proof(both, { base: 'feature' }),
      proof(both, { pr: 8 }),
      proof(both, { reviewer: { family: 'claude', model: 'claude-haiku-5-5', effort: 'medium' } }),
      { ...proof(both), author_association: 'NONE' },
    ];
    for (const one of elsewhere) expect(on({ reviews: [seen(), one] })).toMatchObject({ state: 'failure', description: expect.stringContaining('not judged') });
  });

  it('does not count the review or the judgement once the claims are edited', () => {
    const edited = described(claim('badge-shows'));
    const softer = described('No evidence needed: it is only a small badge');
    for (const now of [edited, softer])
      expect(on({ body: now, reviews: [seen(), proof(both)] })).toMatchObject({ state: 'failure', reviewed: false, description: '❌ The claims changed after the review of aaaaaaa. Run: review-pr 7' });
    expect(on({ body: described(claim('badge-shows', 'The badge shows')), reviews: [seen(`badge-shows (screenshot): The badge shows`), proof(both)] }).description).toContain('1 claim not judged');
    expect(on({ body: `Other words.\n${body}\n\n## More\n\nNotes`, reviews: [seen(), proof(both)] }).state).toBe('success');
  });

  describe('of a claim that was proven', () => {
    const [badge, locked] = text.split('\n');
    const corrected = described(claim('badge-shows'), claim('stays-locked', 'Swiping up does nothing'));
    const newText = claimsFrom(corrected).text;
    const reviewedAgain = { ...review(3, HEAD), body: encode(record(7, HEAD, 'claude', form(), { claims: newText, round: 2 })) };
    const about = (line, proven, number, over) => proof([verdict(line.split(' ')[0], proven)], { number, claims: line, ...over });

    it('stays while its line is the same, so only a changed claim is judged again', () => {
      const reviews = [seen(), proof([both[0], verdict('stays-locked', false)]), reviewedAgain];
      const result = on({ body: corrected, reviews });
      expect(result).toMatchObject({ state: 'failure', description: '❌ 1 claim not judged for aaaaaaa yet. When CI is done, run: review-pr 7' });
      expect(result.evidence.unjudged.map((one) => one.id)).toEqual(['stays-locked']);
      expect(on({ body: corrected, reviews: [...reviews, about(newText.split('\n')[1], true, 4)] })).toMatchObject({
        state: 'success',
        description: '✅ Nothing left to deal with (round 2, 2 claims proven)',
      });
    });

    it('is lost with another id, kind, test or word', () => {
      for (const line of [claim('badge-is-there'), '- badge-shows (log): The lock badge shows on the player', '- badge-shows (test "the badge"): The lock badge shows on the player', claim('badge-shows', 'The lock badge shows on the player.')]) {
        const now = described(line, claim('stays-locked', 'Swiping does nothing'));
        const result = on({ body: now, reviews: [seen(claimsFrom(now).text), proof(both)] });
        expect(result.evidence.unjudged, line).toHaveLength(1);
        expect(result.state).toBe('failure');
      }
    });

    it('ends when a later judgement says no, whatever is proven beside it', () => {
      const reviews = [seen(), proof(both), about(badge, false, 3), about(locked, true, 4)];
      expect(on({ reviews })).toMatchObject({ state: 'failure', blocking: [{ id: 'claim badge-shows' }] });
      expect(on({ reviews: [...reviews, about(badge, true, 5)] }).state).toBe('success');
    });

    it('is not taken from a judgement of another commit or base, or from before one that cannot be read', () => {
      const damaged = { ...review(3, HEAD), body: '<!-- ai-evidence-form:AAAA -->' };
      const elsewhere = [[proof(both, { sha: OLDER })], [proof(both, { base: 'feature' })], [proof(both), damaged]];
      for (const judgements of elsewhere) expect(on({ reviews: [seen(), ...judgements, about(badge, true, 4)] }).description).toContain('1 claim not judged');
    });
  });

  describe('when only the claims changed', () => {
    const softer = described(claim('badge-shows'));
    const looked = (number, body, content, { sha = HEAD, base = 'main' } = {}) => ({
      ...review(number, sha),
      body: encode(newRecordOfClaims({ number: 7, head: { sha }, base: { ref: base } }, number, { family: 'claude', tool: TOOL }, form(content), claimsFrom(body).text)),
    });
    const failed = proof([both[0], verdict('stays-locked', false)]);

    it('asks to look only at them, and tells what they were and how each was judged', () => {
      const { onlyClaims, reviewed } = on({ body: softer, reviews: [seen(), failed] });
      expect(reviewed).toBe(false);
      expect(onlyClaims.before).toMatchObject([
        { line: 'badge-shows (screenshot): The lock badge shows on the player', judged: { proven: true } },
        { line: 'stays-locked (screenshot): Swiping does nothing', judged: { proven: false } },
      ]);
      expect(on({ body: softer, reviews: [seen()] }).onlyClaims.before[0].judged).toBe(null);
      expect(on({ reviews: [seen()] }).onlyClaims).toBe(null);
    });

    it('is enough once the look found nothing, and blocks like any review when it did', () => {
      const reviews = [seen(), failed, looked(2, softer)].map((one, index) => ({ ...one, id: index, submitted_at: `2026-12-23T1${String(index)}:00:00Z` }));
      expect(on({ body: softer, reviews })).toMatchObject({ state: 'success', reviewed: true, description: '✅ Nothing left to deal with (round 2, 1 claim proven)' });
      const dropped = looked(2, softer, { findings: [finding('major', 'The claim about swiping is gone')] });
      expect(on({ body: softer, reviews: [seen(), dropped] })).toMatchObject({ state: 'failure', blocking: [{ id: 'r2#1' }] });
    });

    it('needs a review of the code of this same commit and base', () => {
      const older = { ...seen(), ...review(1, OLDER), body: encode(record(7, OLDER, 'claude', form(), { claims: text })) };
      const otherBase = { ...seen(), body: encode(record(7, HEAD, 'claude', form(), { claims: text, base: 'feature' })) };
      const weak = { ...seen(), body: encode({ ...record(7, HEAD, 'claude', form(), { claims: text }), reviewer: { family: 'claude', model: 'claude-haiku-5-5', effort: 'medium' } }) };
      for (const first of [older, otherBase, weak]) {
        expect(on({ body: softer, reviews: [first] }).onlyClaims).toBe(null);
        expect(on({ body: softer, reviews: [first, looked(2, softer)] })).toMatchObject({ state: 'failure', reviewed: false, onlyClaims: null, description: '❌ No review of aaaaaaa yet. Run: review-pr 7' });
      }
      expect(on({ body: softer, reviews: [looked(1, softer)] })).toMatchObject({ state: 'failure', reviewed: false });
      expect(on({ body: softer, reviews: [seen(), looked(2, softer, {}, { sha: OLDER })] })).toMatchObject({ state: 'failure', reviewed: false });
    });

    it('is no look of the first review, which goes on over the whole change', () => {
      const serious = { ...seen(), body: encode(record(7, HEAD, 'claude', form({ findings: [finding('major')] }), { claims: text })) };
      expect(on({ body: softer, reviews: [serious] })).toMatchObject({ onlyClaims: null, firstReview: { looks: 1, goesOn: true } });
      expect(on({ body: softer, reviews: [serious, looked(2, softer)] }).firstReview).toEqual({ looks: 1, goesOn: true, stoppedAtTheLimit: false });
      const lookedTwice = [seen(), looked(2, softer, { findings: [finding('major')] })];
      expect(on({ body: softer, reviews: lookedTwice }).firstReview).toEqual({ looks: 1, goesOn: false, stoppedAtTheLimit: false });
    });

    it('settles an open finding, or keeps it open, as every review does', () => {
      const serious = { ...seen(), body: encode(record(7, HEAD, 'claude', form({ findings: [finding('minor')] }), { claims: text })) };
      const says = (settled) => on({ body: softer, reviews: [serious, looked(2, softer, { earlier: [{ id: 'r1#1', settled, why: 'The list is never empty.' }] }), proof([both[0]], { number: 3, claims: claimsFrom(softer).text })] }).state;
      expect(says(true)).toBe('success');
      expect(says(false)).toBe('failure');
    });
  });

  it('takes a reviewed reason why none is needed', () => {
    const none = described('No evidence needed: only the README changes');
    expect(on({ body: none, reviews: [seen(claimsFrom(none).text)] })).toMatchObject({ state: 'success', description: '✅ Nothing left to deal with (round 1)' });
  });

  it('blocks on a judgement it cannot read, and it is no review of the code', () => {
    const [damaged, bare] = ['<!-- ai-evidence-form:AAAA -->', `${EVIDENCE_HEADING}Opus 5.6 (medium) judged aaaaaaa`].map((text) => ({ ...review(3, HEAD), body: text }));
    for (const broken of [damaged, bare]) {
      const result = on({ reviews: [seen(), proof(both), broken] });
      expect(result).toMatchObject({ state: 'failure', description: expect.stringContaining('not judged') });
      expect(result.rounds).toHaveLength(1);
    }
    expect(on({ reviews: [seen(), damaged, proof(both, { number: 4 })] }).state).toBe('success');
  });

  it('is still asked for beside open findings', () => {
    const found = { ...review(1, HEAD), body: encode(record(7, HEAD, 'claude', form({ findings: [finding('major')] }), { claims: text })) };
    expect(on({ reviews: [found] }).description).toBe('❌ To deal with: 1 medium (round 1). And 2 claims are not judged yet: review-pr 7');
    expect(on({ reviews: [found, proof([both[0], verdict('stays-locked', false)])] }).description).toBe('❌ To deal with: 1 medium, 1 claim not proven (round 1)');
  });

  it('does not count when an old copy of the tool judged it', () => {
    const tools = [{ commit: TOOL, since: '2026-12-23T11:30:00Z' }, { commit: OLD_TOOL, since: '2026-12-01T00:00:00Z', until: '2026-12-23T11:30:00Z' }];
    const reviewed = { ...review(1, HEAD), body: encode(record(7, HEAD, 'claude', form(), { claims: text, tool: OLD_TOOL })) };
    expect(on({ tools, reviews: [reviewed, proof(both, { tool: OLD_TOOL })] })).toMatchObject({
      state: 'failure',
      reviewed: true,
      description: '❌ The evidence for aaaaaaa was judged by an old copy of review-pr. Run: review-pr 7',
    });
    expect(on({ tools, reviews: [reviewed, proof(both, { tool: OLD_TOOL }), proof(both, { number: 3 })] }).state).toBe('success');
  });

  it('is not asked of the update bots', () => {
    const bot = 'renovate[bot]';
    const commits = [{ sha: HEAD, author: { login: bot }, committer: { login: 'web-flow' }, commit: { verification: { verified: true } } }];
    expect(judged({ evidence: true, author: bot, commits })).toMatchObject({ state: 'success', description: '✅ Dependency update: no AI review needed' });
  });

  it('always fits in the 140 characters of a status', () => {
    const long = 'x'.repeat(200);
    const bodies = ['', described('- it'), described(`- ${'stays-locked'.repeat(4)} (test): It stays locked`), described(`- ${long}`), described(claim(long)), described(claim('a', long.repeat(2))), described('No evidence needed'), described('No evidence needed: no'), described(claim('a'.repeat(60)), claim('a'.repeat(60))), described(...Array.from({ length: 30 }, (_, index) => claim(`c${String(index)}`))), described('No evidence needed: only the README', claim('a')), `${body}\n\n${body}`];
    for (const text of bodies) {
      const { description } = on({ body: text });
      expect([...description].length, description).toBeLessThanOrEqual(140);
      expect(description).not.toContain('No review');
    }
  });

  it('shows every claim in the report', () => {
    expect(report({ number: 7 }, on({ reviews: [seen(), proof([both[0], verdict('stays-locked', false)])] }))).toMatch(/✅ settled \| claim \| `claim badge-shows`[\s\S]*❌ to do \| claim \| `claim stays-locked`/);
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
