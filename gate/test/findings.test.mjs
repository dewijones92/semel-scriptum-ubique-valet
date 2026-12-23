import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  answersFrom,
  commentIds,
  bodyFindings,
  collectFindings,
  summary,
  threadFindings,
  verdict,
} from '../findings.mjs';

const policy = JSON.parse(readFileSync(new URL('../../policy.json', import.meta.url), 'utf8'));
const real = JSON.parse(readFileSync(new URL('./real-review.json', import.meta.url), 'utf8'));

function row(severity) {
  return `<!-- actionable-architecture-row:start -->\n<!-- severity:${severity} -->\n<div>A ${severity} finding.</div>\n<!-- actionable-architecture-row:end -->`;
}

function round(number, ...severities) {
  const rows = severities.length > 0 ? `#### Architecture Findings\n${severities.map(row).join('\n')}` : '';
  return {
    id: number,
    user: { login: 'coderabbitai[bot]' },
    submitted_at: `2026-12-2${String(number)}T10:00:00Z`,
    html_url: `https://example.test/review/${String(number)}`,
    body: `<!-- actionable-findings-layout:v1 -->\n## Review comments\n${rows}`,
  };
}

function thread(roundNumber, severity, { resolved = false, login = 'coderabbitai' } = {}) {
  return {
    isResolved: resolved,
    comments: {
      nodes: [
        {
          url: 'https://example.test/thread',
          author: { login },
          body: `<!-- coderabbit-ai-generated:v1 -->\n\n**<picture><img alt=""></picture> ${severity}** · **Functional Correctness**\n\n**Do the thing.**`,
          pullRequestReview: { databaseId: roundNumber },
        },
      ],
    },
  };
}

function answer(body, { at = '2026-12-29T10:00:00Z', association = 'OWNER' } = {}) {
  return { body, created_at: at, author_association: association };
}

function judge(reviews, threads = [], comments = []) {
  const { findings, rounds } = collectFindings(reviews, threads, comments, policy);
  return { ...verdict(findings, rounds, policy), findings };
}

describe('high and medium feedback always blocks', () => {
  for (const severity of ['Critical', 'Major'])
    it(`blocks an open ${severity} thread in any round`, () => {
      expect(judge([round(1)], [thread(1, severity)]).state).toBe('failure');
      expect(judge([round(1), round(2), round(3), round(4)], [thread(4, severity)]).state).toBe('failure');
    });

  it('blocks a major architecture finding, which has no thread, until it is answered', () => {
    const reviews = [round(1), round(2, 'minor', 'major')];
    expect(judge(reviews).state).toBe('failure');
    const answered = judge(reviews, [], [answer('r2#1: fixed in abc1234\nr2#2: not doing this, it cannot happen here')]);
    expect(answered.state).toBe('success');
  });

  it('treats a severity it does not know as medium', () => {
    expect(judge([round(1), round(2)], [thread(2, 'Spicy')]).state).toBe('failure');
    expect(judge([round(1), round(2, 'spicy')]).state).toBe('failure');
  });
});

describe('low feedback', () => {
  it('blocks in round 1', () => {
    const result = judge([round(1)], [thread(1, 'Minor')]);
    expect(result.state).toBe('failure');
    expect(result.description).toBe('👎 To deal with: 1 low (round 1)');
  });

  it('is ignored when a later round brings nothing worse', () => {
    const result = judge([round(1), round(2, 'minor')], [thread(2, 'Minor'), thread(2, 'Trivial')]);
    expect(result.state).toBe('success');
    expect(result.description).toBe('👍 Only low feedback left: 3 low ignored (round 2)');
  });

  it('blocks when its round also brought something worse, even once that is settled', () => {
    const both = [thread(2, 'Major', { resolved: true }), thread(2, 'Minor')];
    expect(judge([round(1), round(2)], both).state).toBe('failure');
    expect(judge([round(1), round(2, 'major')], [thread(2, 'Minor')], [answer('r2#1: fixed in abc1234')]).state).toBe(
      'failure',
    );
  });

  it('left over from round 1 still blocks in round 2', () => {
    expect(judge([round(1), round(2)], [thread(1, 'Minor')]).state).toBe('failure');
  });

  it('is judged by its own round, not by something worse in another', () => {
    const threads = [thread(2, 'Major', { resolved: true }), thread(3, 'Minor')];
    expect(judge([round(1), round(2), round(3)], threads).state).toBe('success');
  });
});

describe('what settles a finding', () => {
  it('is resolving its thread', () => {
    const result = judge([round(1)], [thread(1, 'Major', { resolved: true })]);
    expect(result.state).toBe('success');
    expect(result.description).toBe('👍 Nothing left to deal with (round 1)');
  });

  it('is never an answer from a stranger, a bot, an answer without a reason, or one from before the review', () => {
    const reviews = [round(1, 'major')];
    for (const comment of [
      answer('r1#1: this is completely fine', { association: 'NONE' }),
      answer('r1#1: this is completely fine', { association: 'CONTRIBUTOR' }),
      answer('r1#1: this is completely fine', { association: 'MEMBER' }),
      answer('r1#1: ok'),
      answer('r1#1: this is completely fine', { at: '2026-12-21T09:59:59Z' }),
      answer('r1#2: this is completely fine'),
    ])
      expect(judge(reviews, [], [comment]).state).toBe('failure');
  });

  it('counts an answer added to an older comment by editing it', () => {
    const edited = { ...answer('r1#1: fixed in abc1234', { at: '2026-12-01T00:00:00Z' }), updated_at: '2026-12-29T00:00:00Z' };
    expect(judge([round(1, 'major')], [], [edited]).state).toBe('success');
  });

  it('reads answers written as a list or in code marks', () => {
    const ids = answersFrom([answer('- `r1#1`: fixed in abc1234\n* R1#2: not doing this one')]).map((a) => a.id);
    expect(ids).toEqual(['r1#1', 'r1#2']);
  });

  it('is resolving, for a comment by a person, which blocks in any round', () => {
    const reviews = [round(1), round(2)];
    expect(judge(reviews, [thread(2, 'Minor', { login: 'someone' })]).description).toContain('1 from a person');
    expect(judge(reviews, [thread(2, 'Minor', { login: 'someone', resolved: true })]).state).toBe('success');
  });
});

describe('rounds', () => {
  it('counts full reviews in time order, leaving out chat replies and other people', () => {
    const reply = { ...round(2), id: 9, body: '' };
    const person = { ...round(2), id: 8, user: { login: 'someone' } };
    const { findings, rounds } = collectFindings([round(3), reply, person, round(1)], [thread(3, 'Minor')], [], policy);
    expect(rounds).toBe(2);
    expect(findings[0].round).toBe(2);
  });

  it('takes a thread it cannot place as round 1', () => {
    expect(judge([round(1), round(2)], [thread(99, 'Minor')]).state).toBe('failure');
  });

  it('passes a review that found nothing', () => {
    expect(judge([]).description).toBe('👍 Nothing left to deal with (no findings)');
  });
});

describe('a real CodeRabbit review', () => {
  it('is read finding by finding', () => {
    for (const review of real) {
      const ids = new Set(review.threads.flatMap(commentIds));
      const found = bodyFindings(review.body, ids);
      const of = (kind) => found.filter((f) => f.kind === kind).map((f) => f.severity);
      expect(of('architecture')).toEqual(review.architecture);
      expect(of('comment')).toEqual(review.comments);
      expect(of('unreadable')).toEqual([]);
      expect(review.threads.map((body) => threadFindings(body).map((f) => f.severity))).toEqual(review.threadSeverities);
      for (const finding of found) expect(finding.title.length).toBeGreaterThan(20);
    }
  });

  it('blocks when any part of it changes shape', () => {
    const [review] = real;
    const ids = new Set(review.threads.flatMap(commentIds));
    for (const [from, to] of [
      ['layout:v1', 'layout:v2'],
      ['## Review comments', '## Findings'],
      ['actionable-architecture-row', 'renamed-row'],
      ['#### Inline Comments', '#### Outside The Diff'],
    ]) {
      const body = review.body.replaceAll(from, to);
      expect(body).not.toBe(review.body);
      expect(bodyFindings(body, ids).some((f) => f.kind === 'unreadable')).toBe(true);
    }
    const oneRow = review.body.replace('actionable-architecture-row:start', 'renamed-row:start');
    expect(bodyFindings(oneRow, ids).some((f) => f.kind === 'unreadable')).toBe(true);
  });

  it('counts a review with an unknown layout as a round with something open', () => {
    const [review] = real;
    const changed = { ...round(1), body: review.body.replaceAll('layout:v1', 'layout:v2') };
    expect(judge([changed]).state).toBe('failure');
  });

  it('blocks when the comments it lists are fewer than it says', () => {
    for (const review of real) {
      const body = review.body.replaceAll('<!-- cr-comment:v1:', '<!-- cr-comment:v2:');
      const everyId = new Set([...review.threads.flatMap(commentIds), ...[...body.matchAll(/#finding-(\w+)/g)].map((m) => m[1])]);
      expect(bodyFindings(body, everyId).some((f) => f.kind === 'unreadable')).toBe(true);
    }
  });

  it('counts any review text it does not know as a round with something open', () => {
    expect(judge([{ ...round(1), body: '## Findings v9 - Major: SQL injection' }]).state).toBe('failure');
    expect(collectFindings([{ ...round(1), body: '' }], [], [], policy).rounds).toBe(0);
    expect(collectFindings([round(1)], [], [], policy).rounds).toBe(1);
  });

  it('blocks when an inline comment it lists has no thread', () => {
    const [review] = real;
    const found = bodyFindings(review.body, new Set());
    expect(found.filter((f) => f.kind === 'unreadable')).toHaveLength(review.threadSeverities.flat().length);
  });
});

describe('a thread that holds several findings', () => {
  it('counts each one, so a Major cannot hide behind a Minor', () => {
    const several = thread(1, 'Minor');
    several.comments.nodes[0].body += '\n\n**<picture><img alt=""></picture> Major** · **Security & Privacy**\n\n**Do the other thing.**';
    expect(judge([round(1)], [several]).description).toBe('👎 To deal with: 1 medium, 1 low (round 1)');
  });
});

describe('the summary', () => {
  it('lists what is to do, ignored and settled, and how to settle it', () => {
    const { findings, ...result } = judge(
      [round(1), round(2, 'minor')],
      [thread(1, 'Major'), thread(1, 'Minor', { resolved: true })],
    );
    const text = summary(7, result, findings);
    expect(text).toContain('| 👎 to do | medium | 1 | thread |');
    expect(text).toContain('| 🙈 ignored | low | 2 | `r2#1` |');
    expect(text).toContain('| ✅ settled | low | 1 | thread |');
    expect(text).toContain('`r1#2: fixed in abc1234`');
  });
});
