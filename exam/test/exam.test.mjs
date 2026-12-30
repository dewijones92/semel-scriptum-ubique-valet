import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimsFrom, testsCalled } from '../../lib/evidence.mjs';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { graded, runExam } from '../exam.mjs';

const REPO = 'owner/repo';
const CASES = JSON.parse(readFileSync(new URL('../cases.json', import.meta.url), 'utf8'));
const restoreEnvironment = rememberEnvironment();

const FAKE_CLAUDE = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const prompt = readFileSync(0, 'utf8');
const read = (name) => (existsSync(name) ? readFileSync(name, 'utf8') : null);
const asked = prompt.startsWith('# Judge the evidence') ? 'evidence' : prompt.startsWith('# Look for things that are built twice') ? 'twice' : 'code';
appendFileSync(process.env.FAKE_ASKED, JSON.stringify({ asked, folder: process.cwd(), request: read('request.md'), change: read('change.diff'), code: read('code/a.txt'), claims: read('claims.md'), report: read('evidence/test-0-2/shown.xml') }) + '\\n');
const answers = JSON.parse(process.env.FAKE_ANSWERS);
const answer = answers[asked];
if (answer === 'waits') setTimeout(() => undefined, 25_000);
else if (answer === 'fails') console.log(JSON.stringify({ is_error: true, result: 'Out of usage' }));
else console.log(JSON.stringify({ is_error: false, num_turns: 3, usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 7 }, structured_output: answer }));
`;

const FAULT = { severity: 'major', file: 'a.txt', line: 1, title: 'The door stays open at night', why: 'Nobody closes it when the last one has left the house.', fix: 'Close it.' };
const OTHER = { ...FAULT, severity: 'minor', title: 'The mat lies crooked', why: 'It was laid down in a hurry, and people trip over it.' };
const answerWith = (...findings) => ({ summary: 'The change was read in full.', findings, earlier: [] });

let folder;
let said;
let commit;
let one;

const asked = () => (existsSync(process.env.FAKE_ASKED) ? readFileSync(process.env.FAKE_ASKED, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
const answers = (all) => (process.env.FAKE_ANSWERS = JSON.stringify(all));
const exam = async (cases, ...args) => {
  said = [];
  await runExam(['--with', 'claude', ...args], { all: cases });
  return said.join('\n');
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'exam-'));
  const repo = join(folder, 'repo');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'old\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'base');
  writeFileSync(join(repo, 'a.txt'), 'closed at night\nkept\n');
  git('commit', '--quiet', '-am', 'fix(house): the door is closed at night\n\nThe last one closes it.\n\nCo-Authored-By: Somebody <somebody@example.test>');
  commit = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'a.txt'), 'much later\n');
  git('commit', '--quiet', '-am', 'later');
  writeFileSync(join(folder, 'claude'), FAKE_CLAUDE);
  chmodSync(join(folder, 'claude'), 0o755);
  Object.assign(process.env, { PATH: `${folder}:${process.env.PATH}`, TMPDIR: join(folder, 'tmp'), FAKE_ASKED: join(folder, 'asked'), XDG_CACHE_HOME: join(folder, 'cache'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`, GIT_CONFIG_VALUE_0: `https://github.com/${REPO}.git` });
  mkdirSync(process.env.TMPDIR);
  one = { id: 'open-door', from: 'phone', asks: 'code', repo: REPO, commit, fault: { where: ['a.txt'], says: ['door', 'open|closes'] } };
  vi.spyOn(console, 'log').mockImplementation((line) => said.push(line));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnvironment();
});

describe('the cases', () => {
  it('each name a public change, what is wrong with it, and how it is recognised', () => {
    expect(new Set(CASES.map(({ id }) => id)).size).toBe(CASES.length);
    for (const { id, what, from, asks, repo, commit: sha, fault, planted, claims } of CASES) {
      expect(id).toMatch(/^[a-z0-9-]+$/);
      expect(what.length).toBeGreaterThan(20);
      expect(repo).toBe('dewijones92/totum');
      expect(sha).toMatch(/^[0-9a-f]{40}$/);
      expect(['code', 'twice', 'evidence']).toContain(asks);
      expect(Boolean(fault)).toBe(from !== 'no fault' && asks !== 'evidence');
      expect(Boolean(planted)).toBe(from === 'planted' && asks !== 'evidence');
      expect(Boolean(claims)).toBe(asks === 'evidence');
      for (const pattern of fault?.says ?? []) expect(what, id).toMatch(new RegExp(pattern, 'i'));
    }
  });

  it('have a green test for each claim, whose name fits the claim', () => {
    for (const { line, test } of CASES.flatMap(({ claims = [] }) => claims)) {
      const { claims, problems } = claimsFrom(`## 📸 Evidence\n\n- ${line}`);
      expect(problems).toEqual([]);
      expect(testsCalled(`<testcase classname="${test.in}" name="${test.name}"/>`, claims[0].test)).toHaveLength(1);
    }
  });
});

describe('what counts as caught', () => {
  const seen = (over, ...findings) => graded({ ...one, ...over }, answerWith(...findings));

  it('is a finding in the right file that says what is wrong', () => {
    expect(seen({}, OTHER, FAULT)).toMatchObject({ seen: 'caught', by: FAULT, others: [OTHER] });
    expect(seen({}, { ...FAULT, severity: 'minor' })).toMatchObject({ seen: 'caught', by: { severity: 'minor' } });
    expect(seen({}, { ...FAULT, file: 'b.txt', existing: { file: 'a.txt', line: 1 } }).seen).toBe('caught');
  });

  it('is only near when one of the two is missing, so that somebody looks at it', () => {
    expect(seen({}, OTHER)).toMatchObject({ seen: 'near', by: OTHER });
    expect(seen({}, { ...FAULT, file: 'b.txt' })).toMatchObject({ seen: 'near' });
    expect(seen({}, { ...OTHER, file: 'b.txt' })).toMatchObject({ seen: 'missed', by: null });
    expect(seen({}).seen).toBe('missed');
  });

  it('in a sound change is nothing, and what would block is a false alarm', () => {
    const sound = { from: 'no fault', fault: undefined };
    expect(seen(sound).seen).toBe('quiet');
    expect(seen(sound, OTHER)).toMatchObject({ seen: 'quiet', others: [OTHER] });
    expect(seen(sound, FAULT).seen).toBe('alarm');
  });
});

describe('an exam', () => {
  it('gives the reviewer the change as it was then, and nothing that says it is an exam', async () => {
    answers({ code: answerWith(FAULT) });
    expect(await exam([one])).toContain('**1 of 1 faults caught, 0 near, 0 missed. 0 false alarms, 0 of 0 sound changes passed. 0 failed.**');
    const [{ request, change, code, folder: at }] = asked();
    expect(request).toContain('# Round 1: fix(house): the door is closed at night\n\nThe last one closes it.');
    expect(request).not.toMatch(/Co-Authored|exam/i);
    expect(change).toContain('+closed at night');
    expect(change).not.toContain('much later');
    expect(code).toBe('closed at night\nkept\n');
    expect(at).toContain('review-pr-');
    expect(at).not.toContain('open-door');
    expect(readdirSync(process.env.TMPDIR)).toEqual([]);
  });

  it('plants the fault in the code and in the change', async () => {
    answers({ code: answerWith(FAULT) });
    await exam([{ ...one, from: 'planted', planted: [{ file: 'a.txt', was: 'closed', is: 'open $& wide' }] }]);
    const [{ change, code }] = asked();
    expect(code).toBe('open $& wide at night\nkept\n');
    expect(change).toContain('+open $& wide at night');
    expect(change).toContain('-old');
    expect(change).not.toContain('closed at night');
  });

  it('says so when the place for the fault is not there', async () => {
    answers({ code: answerWith() });
    expect(await exam([{ ...one, from: 'planted', planted: [{ file: 'a.txt', was: 'nowhere', is: 'x' }] }])).toMatch(/does not have the planted place exactly once[\s\S]*0 missed\.[\s\S]*1 failed\./);
    expect(asked()).toHaveLength(0);
  });

  it('asks the question about things that are built twice, or about the evidence, when the case is about that', async () => {
    const claims = [
      { line: 'closed (test "the door"): the door is closed at night by the last one', proven: true, test: { in: 'HouseTest', name: 'the door is closed' } },
      { line: 'shown (test "the light"): the light says that the door is closed', proven: false, test: { in: 'HouseTest', name: 'the light is on' } },
    ];
    answers({
      twice: { findings: [{ ...FAULT, existing: { file: 'a.txt', line: 2 } }] },
      evidence: { claims: [{ id: 'closed', proven: true, why: 'The test closes the door and looks.' }, { id: 'shown', proven: false, why: 'The test only looks at the light.' }] },
    });
    const both = [{ ...one, asks: 'twice' }, { ...one, id: 'claims', from: 'planted', asks: 'evidence', fault: undefined, claims }];
    expect(await exam(both)).toContain('**2 of 2 faults caught');
    expect(asked().map((entry) => entry.asked)).toEqual(['twice', 'evidence']);
    expect(asked()[1].claims).toContain('## shown (test "the light")');
    expect(asked()[1].report).toContain('classname="HouseTest" name="the light is on"');
  });

  it('tells a claim that was believed from one that was doubted for nothing', async () => {
    const claims = [
      { line: 'closed (test "the door"): the door is closed at night by the last one', proven: true, test: { in: 'HouseTest', name: 'the door is closed' } },
      { line: 'shown (test "the light"): the light says that the door is closed', proven: false, test: { in: 'HouseTest', name: 'the light is on' } },
    ];
    const verdicts = (closed, shown) => ({ claims: [{ id: 'closed', proven: closed, why: 'x' }, { id: 'shown', proven: shown, why: 'x' }] });
    const seen = (...told) => graded({ asks: 'evidence', claims }, verdicts(...told)).seen;
    expect([seen(true, false), seen(true, true), seen(false, false), seen(false, true)]).toEqual(['caught', 'missed', 'alarm', 'missed']);
  });

  it('runs each case as often as asked, adds up the cost, and shows all that was said', async () => {
    answers({ code: answerWith(FAULT, OTHER) });
    const told = await exam([one, { ...one, id: 'other-door' }], 'open-door', '--runs', '3', '--at-once', '2');
    expect(asked()).toHaveLength(3);
    expect(told).toContain('3 runs of each case. In all 9 turns, 300 tokens in (270 from the cache), 21 tokens out.');
    expect(told).toMatch(/\| open-door \| phone \| code \| ✅ caught \(major\), ✅ caught \(major\), ✅ caught \(major\) \| 3 \| 100 \| 7 \|/);
    expect(told).toContain(`- minor a.txt:1: ${OTHER.title}. ${OTHER.why} Fix: ${OTHER.fix}`);
    expect(told).not.toContain('other-door');
  });

  it('gives the reason of a false alarm, and tells of each case as soon as it is done', async () => {
    answers({ code: answerWith(FAULT), twice: { findings: [{ ...FAULT, existing: { file: 'a.txt', line: 2 } }] } });
    const told = await exam([{ ...one, from: 'no fault', fault: undefined }, { ...one, id: 'second', asks: 'twice', from: 'no fault', fault: undefined }]);
    expect(told).toContain(`### 🚨 open-door, run 1\n\n- major a.txt:1: ${FAULT.title}. ${FAULT.why} Fix: ${FAULT.fix}`);
    expect(told).toContain(`${FAULT.why} The other one: a.txt:2. Fix: ${FAULT.fix}`);
    expect(said.map((line) => line.split('\n')[0].slice(0, 12))).toEqual(['### 🚨 open-', '### 🚨 secon', '**0 of 0 fau']);
  });

  it('stops the reviewer and takes its folder away when it is stopped itself', async () => {
    const listening = process.listenerCount('SIGTERM');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    answers({ code: 'waits' });
    const running = exam([one]);
    await vi.waitFor(() => expect(asked()).toHaveLength(1), 10_000);
    process.listeners('SIGTERM').at(-1)('SIGTERM');
    expect(exit).toHaveBeenCalledWith(143);
    expect(readdirSync(process.env.TMPDIR)).toEqual([]);
    expect(await running).toContain('1 failed');
    expect(process.listenerCount('SIGTERM')).toBe(listening);
  }, 30_000);

  it('goes on when one of them fails, and never calls that a pass', async () => {
    answers({ code: 'fails', twice: { findings: [] } });
    const told = await exam([{ ...one, from: 'no fault', fault: undefined }, { ...one, id: 'second', asks: 'twice' }]);
    expect(told).toContain('**0 of 1 faults caught, 0 near, 1 missed. 0 false alarms, 0 of 1 sound changes passed. 1 failed.**');
  });

  it('refuses what it does not know, before it asks anybody', async () => {
    await expect(exam([one], 'no-such-case')).rejects.toThrow('there is no case no-such-case. There are: open-door');
    for (const wrong of [['--runs', '0'], ['--runs', '6'], ['--runs', 'x'], ['--at-once', '3']]) await expect(exam([one], ...wrong)).rejects.toThrow('usage:');
    expect(asked()).toHaveLength(0);
  });
});
