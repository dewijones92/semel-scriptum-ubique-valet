import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { encode, newRecord, newRecordOfClaims } from '../../lib/form.mjs';
import { findingsFrom, roundsFrom } from '../../lib/judge.mjs';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { prepare } from '../review.mjs';

const folder = mkdtempSync(join(tmpdir(), 'prepare-'));
const repo = join(folder, 'repo');
const restoreEnvironment = rememberEnvironment();
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const commits = [];

function commit(name, text) {
  writeFileSync(join(repo, name), text);
  git('add', '.');
  git('commit', '--quiet', '-m', name);
  commits.push(git('rev-parse', 'HEAD'));
}

beforeAll(() => {
  mkdirSync(repo);
  git('init', '--quiet', '-b', 'main');
  commit('base.txt', 'base\n');
  git('switch', '--quiet', '-c', 'work');
  commit('first.txt', 'first\n');
  commit('second.txt', 'second\n');
  writeFileSync(join(repo, 'package-lock.json'), 'LOCKED\n');
  commit('third.txt', 'third\n');
  git('update-ref', 'refs/pull/7/head', 'HEAD');
  git('switch', '--quiet', 'main');
  writeFileSync(join(folder, 'gh'), '#!/bin/sh\nfrom="$3"\nto="$4"\nshift 5\nexec git clone "$@" "$from" "$to"\n');
  chmodSync(join(folder, 'gh'), 0o755);
  writeFileSync(join(folder, 'gitconfig'), '[color]\n\tui = always\n[diff]\n\texternal = false\n');
  process.env.PATH = `${folder}:${process.env.PATH}`;
  process.env.XDG_CACHE_HOME = join(folder, 'cache');
  process.env.GIT_CONFIG_GLOBAL = join(folder, 'gitconfig');
});

afterAll(restoreEnvironment);

function review(id, sha, body) {
  return { id, author_association: 'OWNER', submitted_at: `2026-12-23T1${String(id)}:00:00Z`, html_url: '', commit_id: sha, body };
}

function prepared(reviews) {
  const out = mkdtempSync(join(folder, 'out-'));
  const rounds = roundsFrom(reviews, 7, [{ commit: TOOL, since: '2026-12-01T00:00:00Z' }]);
  const pr = { number: 7, title: 't', body: '', head: { sha: commits.at(-1) }, base: { ref: 'main' } };
  prepare(repo, pr, { rounds, findings: findingsFrom(rounds, []) }, out);
  return (name) => readFileSync(join(out, name), 'utf8');
}

const TOOL = 'd'.repeat(40);
const sound = (sha, tool = TOOL) => encode(newRecord({ number: 7, head: { sha }, base: { ref: 'main' } }, 1, { family: 'claude', tool }, { summary: 'The change is sound.', findings: [], earlier: [] }));

it('gives the reviewer the code and a plain diff, whatever the git settings', () => {
  const read = prepared([]);
  expect(read('code/third.txt')).toBe('third\n');
  expect(read('change.diff')).toMatch(/\+first\n[\s\S]*\+second\n[\s\S]*\+third\n/);
  expect(read('change.diff')).not.toMatch(/\u001b|\+LOCKED|\+base/);
  expect(read('change.diff')).toContain('package-lock.json');
  expect(read('working-rules.md')).toContain('How we work');
  expect(() => read('since-last-review.diff')).toThrow('ENOENT');
});

it('counts from the last review that could be read and was made as the policy asks', () => {
  const good = review(1, commits[1], sound(commits[1]));
  const since = prepared([good])('since-last-review.diff');
  expect(since).toMatch(/\+second\n[\s\S]*\+third\n/);
  expect(since).not.toContain('+first');
  const unreadable = review(2, commits[3], '<!-- ai-review-form:AAAA -->');
  expect(prepared([good, unreadable])('since-last-review.diff')).toBe(since);
  expect(prepared([unreadable])('since-last-review.diff')).toContain('+first');
  expect(prepared([review(1, commits[1], sound(commits[1], 'e'.repeat(40)))])('since-last-review.diff')).toContain('+first');
});

it('does not count from a look at only the claims, which saw no code', () => {
  const pr = { number: 7, head: { sha: commits[2] }, base: { ref: 'main' } };
  const claims = encode(newRecordOfClaims(pr, 2, { family: 'claude', tool: TOOL }, { summary: 'The claims are right.', findings: [], earlier: [] }, 'a (log): b'));
  const since = prepared([review(1, commits[1], sound(commits[1])), review(2, commits[2], claims)])('since-last-review.diff');
  expect(since).toMatch(/\+second\n[\s\S]*\+third\n/);
});

it('refuses a change that is in the base branch already', () => {
  const merged = { number: 7, title: 't', body: '', head: { sha: commits[0] }, base: { ref: 'main' } };
  expect(() => prepare(repo, merged, { rounds: [], findings: [] }, mkdtempSync(join(folder, 'out-')))).toThrow('nothing that main does not have');
});

it('shows the whole change when the last reviewed commit is gone', () => {
  const gone = 'c'.repeat(40);
  expect(prepared([review(1, gone, sound(gone))])('since-last-review.diff')).toContain('+first');
});
