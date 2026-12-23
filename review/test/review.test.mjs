import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decode, newRecord } from '../../lib/form.mjs';
import { findingsFrom, roundsFrom } from '../../lib/judge.mjs';
import { bodyFor, request, wrongPlaces } from '../review.mjs';
import { familyFrom, formFrom } from '../reviewers.mjs';

const HEAD = 'a'.repeat(40);
const finding = { severity: 'major', file: 'src/a.mjs', line: 2, title: 'Fails on an empty list', why: 'It divides by zero then.', fix: 'Return early.' };
const form = (over) => ({ summary: 'The change is mostly sound.', findings: [finding], earlier: [], ...over });

function posted(body, id = 1) {
  return { id, author_association: 'OWNER', submitted_at: `2026-12-23T1${String(id)}:00:00Z`, html_url: '', commit_id: HEAD, body };
}

describe('who reviews', () => {
  it('is the family of the agent that runs the command', () => {
    expect(familyFrom({ CLAUDECODE: '1' })).toBe('claude');
    expect(familyFrom({ ANTIGRAVITY_AGENT: '1' })).toBe('gemini');
    expect(familyFrom({})).toBe(null);
  });
});

describe("the reviewer's answer", () => {
  it('is the filled in form', () => {
    expect(formFrom(`a warning\n${JSON.stringify({ is_error: false, structured_output: form() })}`)).toEqual(form());
  });

  it('is refused when there is no form', () => {
    expect(() => formFrom('You are out of usage')).toThrow('gave no answer');
    expect(() => formFrom('{"is_error":true,"result":"Not signed in"}')).toThrow('Not signed in');
    expect(() => formFrom('{"status":"SUCCESS","response":"Looks good!"}')).toThrow('did not fill in the form');
  });

  it('must point at a line that exists', () => {
    const code = mkdtempSync(join(tmpdir(), 'code-'));
    mkdirSync(join(code, 'src'));
    writeFileSync(join(code, 'src/a.mjs'), 'one\ntwo\n');
    writeFileSync(`${code}-secret`, 'x');
    const wrong = (over) => wrongPlaces(form({ findings: [{ ...finding, ...over }] }), code).length;
    expect(wrong({})).toBe(0);
    expect(wrong({ line: 9 })).toBe(1);
    expect(wrong({ file: 'src/b.mjs' })).toBe(1);
    expect(wrong({ file: 'src' })).toBe(1);
    expect(wrong({ file: `../${code.split('/').at(-1)}-secret`, line: 1 })).toBe(1);
  });
});

describe('what is posted', () => {
  it('shows people the findings and holds the same form for the gate', () => {
    const record = newRecord(7, HEAD, 'claude', form());
    const body = bodyFor(record, 1);
    expect(body).toContain('Round 1: Opus 5.6 (medium) reviewed aaaaaaa');
    expect(body).toContain('`r1#1` major: Fails on an empty list');
    expect(decode(body)).toEqual(record);
  });

  it('keeps the form whole when the text is too long for GitHub', () => {
    const long = { ...finding, why: '界'.repeat(1200), fix: '界'.repeat(600) };
    const record = newRecord(7, HEAD, 'claude', form({ findings: Array(20).fill(long), earlier: Array(100).fill({ id: 'r1#1', settled: true, why: '界'.repeat(600) }) }));
    const body = bodyFor(record, 2);
    expect(body.length).toBeLessThan(65_536);
    expect(decode(body)).toEqual(record);
  });
});

describe('the request for the next round', () => {
  it('lists what is open and what the author said about it', () => {
    const reviews = [posted(bodyFor(newRecord(7, HEAD, 'claude', form({ findings: [finding, { ...finding, title: 'Leaks a file handle' }] })), 1))];
    const rounds = roundsFrom(reviews, 7);
    const comments = [{ author_association: 'OWNER', updated_at: '2026-12-23T15:00:00Z', body: 'r1#2: not doing this, it closes itself' }];
    const text = request({ title: 'feat: a thing', body: 'What it does' }, { rounds, findings: findingsFrom(rounds, comments) });
    expect(text).toContain('# Round 2: feat: a thing');
    expect(text).toMatch(/Open findings[\s\S]*r1#1[\s\S]*dealt with[\s\S]*r1#2[\s\S]*it closes itself/);
  });
});
