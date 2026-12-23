import { describe, expect, it } from 'vitest';
import { claimsFrom, fileProblem, namesFor, testsCalled, testsIn } from '../evidence.mjs';
import { policy } from '../form.mjs';

const MB = 1024 * 1024;
const BADGE = '- badge-shows (screenshot): The lock badge shows on the player while it is locked';
const LOCKED = '- `stays-locked` (test "swiping while locked"): Swiping changes nothing while the player is locked';
const section = (...lines) => `What it does.\n\n## 📸 Evidence\n\n${lines.join('\n')}\n`;
const wrong = (body) => claimsFrom(body).problems;

describe('claims in the description', () => {
  it('are one line each: an id, the kind of proof, and what should be true', () => {
    const read = claimsFrom(section(BADGE, LOCKED, '* restart (log): The queue is still there after a restart'));
    expect(read.problems).toEqual([]);
    expect(read.claims).toEqual([
      { id: 'badge-shows', kind: 'screenshot', text: 'The lock badge shows on the player while it is locked' },
      { id: 'stays-locked', kind: 'test', test: 'swiping while locked', text: 'Swiping changes nothing while the player is locked' },
      { id: 'restart', kind: 'log', text: 'The queue is still there after a restart' },
    ]);
    expect(read.text.split('\n')[1]).toBe('stays-locked (test "swiping while locked"): Swiping changes nothing while the player is locked');
  });

  it('can be a reason why no evidence is needed', () => {
    expect(claimsFrom(section('No evidence needed: only the README changes'))).toEqual({
      claims: [],
      problems: [],
      text: 'No evidence needed: only the README changes',
    });
    expect(wrong(section('No evidence needed'))[0]).toContain('No evidence needed: <reason>');
    expect(wrong(section('No evidence needed: no'))).toHaveLength(1);
    expect(wrong(section('No evidence needed: only the README changes', BADGE))).toHaveLength(1);
  });

  it('survive Windows line ends, an emoji on either side, text around them and a signature below', () => {
    const body = `Intro\n\n## Evidence 📸\nEach one has a test.\n\n${BADGE}\n\n${LOCKED}\n\n🤖 Made by a tool\n\n## Notes\n- not a claim\n`;
    for (const text of [body, body.replaceAll('\n', '\r\n')]) {
      expect(wrong(text)).toEqual([]);
      expect(claimsFrom(text).claims).toHaveLength(2);
    }
  });

  it('do not count in a comment or in a code block', () => {
    expect(wrong(`<!--\n${section(BADGE)}\n-->`)[0]).toContain('## 📸 Evidence');
    expect(wrong(`\`\`\`\n${section(BADGE)}\`\`\`\n${section(LOCKED)}`)).toEqual([]);
  });

  it('are refused, with what to write instead, when a line is not one', () => {
    const lines = [
      '- the badge shows',
      '- Badge-Shows (screenshot): The lock badge shows on the player',
      'badge-shows (video): The lock badge shows on the player',
      '- [x] badge-shows (screenshot): The lock badge shows on the player',
      '- ../badge (screenshot): The lock badge shows on the player',
      '- badge-shows (screenshot): works',
      `- badge-shows (screenshot): ${'long '.repeat(80)}`,
      `- ${'a'.repeat(61)} (screenshot): The lock badge shows on the player`,
      `${BADGE}\n  and stays there`,
    ];
    for (const line of lines) expect(wrong(section(LOCKED, '', line)), line).toHaveLength(1);
    expect(wrong(section('- the badge shows'))[0]).toContain('- lock-badge (screenshot): what should be true');
  });

  it('name the test they point at, by any part of its name', () => {
    for (const name of ['a > b: works (twice)', "it's locked", 'LockTest.swipes']) expect(claimsFrom(section(`- a (test "${name}"): It stays locked`)).claims[0].test).toBe(name);
    expect(claimsFrom(section('- a (test “swiping while locked”): It stays locked')).claims[0].test).toBe('swiping while locked');
    for (const kind of ['test', 'test ""', 'test "it"', 'test swiping while locked', 'screenshot "swiping while locked"'])
      expect(wrong(section(`- a (${kind}): It stays locked`)), kind).toHaveLength(1);
    expect(wrong(section('- a (test): It stays locked'))[0]).toContain('(test "part of its name")');
  });

  it('are refused when there are none, two of a name, too many, or two sections', () => {
    for (const body of [null, '', 'No section', section(''), section('It works.')]) expect(wrong(body)).toHaveLength(1);
    expect(wrong(section(BADGE, BADGE))).toHaveLength(1);
    const many = Array.from({ length: policy.evidence.maxClaims + 1 }, (_, index) => `- c${String(index)} (log): It does thing number ${String(index)}`);
    expect(wrong(section(...many))).toHaveLength(1);
    expect(wrong(`${section(BADGE)}\n${section(LOCKED)}`)).toHaveLength(1);
  });
});

describe('the tests in a JUnit report', () => {
  const passed = '<testcase name="swiping does nothing()" classname="com.example.LockTest" time="0.1"/>';
  const failed = '<testcase classname="lock.test.js" name="the lock &gt; says &quot;locked&quot; &amp; stays">\n<failure message="a > b">at line 3</failure>\n</testcase>';
  const report = `<?xml version="1.0"?>\n<testsuite tests="2">${passed}\n<system-out><![CDATA[<testcase name="printed, never run"/>]]></system-out>${failed}<system-err/></testsuite>`;

  it('are kept with their result, without what they printed', () => {
    expect(testsIn(report)).toEqual([passed, failed]);
    expect(testsIn(failed.replace('</failure>', '</failure><system-out>noise</system-out>'))).toEqual([failed]);
    expect(testsIn('<checkstyle/>')).toEqual([]);
  });

  it('are read quickly, whatever a broken report holds', () => {
    for (const part of ['<testcase>', '<testcase name="', '<testcase ', '<system-out>', '<system-out a="', "<testcase '"]) {
      const started = Date.now();
      expect(testsCalled(part.repeat(policy.evidence.maxFileMB * MB / part.length), 'swiping')).toEqual([]);
      expect(Date.now() - started, part).toBeLessThan(3000);
    }
  });

  it('are found by any part of the class and the name', () => {
    expect(testsCalled(report, 'swiping does nothing')).toEqual([passed]);
    expect(testsCalled(report, 'LockTest.swiping')).toEqual([passed]);
    expect(testsCalled(report, 'the lock > says "locked" & stays')).toEqual([failed]);
    for (const name of ['printed, never run', 'a > b', 'line 3', 'Swiping does']) expect(testsCalled(report, name), name).toEqual([]);
  });
});

describe('a file of evidence', () => {
  const png = Buffer.from('89504e470d0a1a0a00', 'hex');

  it('is named after a claim, and its type fits the kind', () => {
    expect(namesFor({ id: 'badge-shows', kind: 'screenshot' })).toEqual(['badge-shows.png', 'badge-shows.jpg']);
    expect(fileProblem('badge-shows.png', png)).toBe(null);
    expect(fileProblem('badge-shows.jpg', Buffer.from('ffd8ffe0', 'hex'))).toBe(null);
    expect(fileProblem('restart.json', Buffer.from('{}'))).toBe(null);
  });

  it('never has a name that leads anywhere else', () => {
    for (const name of ['../badge.png', '/etc/badge.png', 'a/badge.png', '..', '.png', 'badge.png/', 'badge.PNG', 'badge\n.png', 'badge.png\n', 'badge.sh', 'badge.mp4', 'badge.svg', 'badge.xml', 'badge','-badge.png'])
      expect(fileProblem(name, png), name).toContain('name');
  });

  it('is not empty, not too big, and really a picture when it says so', () => {
    expect(fileProblem('restart.txt', Buffer.alloc(0))).toContain('empty');
    expect(fileProblem('restart.txt', Buffer.alloc(policy.evidence.maxFileMB * MB + 1))).toContain('MB');
    expect(fileProblem('badge-shows.png', Buffer.from('<html>'))).toContain('not a .png');
  });
});
