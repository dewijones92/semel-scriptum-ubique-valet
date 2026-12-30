import { describe, expect, it } from 'vitest';
import { formSchema, problems, twiceSchema } from '../../lib/form.mjs';
import { addedLines, bothLooks, filesIn, withNote, wrongTwice } from '../twice.mjs';

const finding = (over) => ({ severity: 'minor', file: 'src/NewList.kt', line: 3, title: 'Fails on an empty list', why: 'Given an empty list it divides by zero.', fix: 'Return early.', ...over });
const twice = (over) => ({ severity: 'major', file: 'src/NewList.kt', line: 7, existing: { file: 'src/OldList.kt', line: 9 }, title: 'The list with grips exists twice', why: 'A fix to the grip would be forgotten in one.', fix: 'Use OldList.', ...over });
const form = (...findings) => ({ summary: 'The change is sound.', findings, earlier: [] });
const DIFF = ['diff --git a/src/NewList.kt b/src/NewList.kt', '--- /dev/null', '+++ b/src/NewList.kt', '@@ -0,0 +1,3 @@', '+one', '+', '+two', ' kept', '-gone'].join('\n');

describe('how much a change adds', () => {
  it('counts the lines of code, not the empty ones, documents, settings and tests', () => {
    expect(addedLines(DIFF)).toBe(2);
    for (const file of ['docs/a.md', 'a.json', '.github/workflows/ci.yml', 'src/test/A.kt', 'src/androidTest/A.kt', 'lib/a.test.mjs', 'src/ListTest.kt'])
      expect(addedLines(DIFF.replaceAll('src/NewList.kt', file)), file).toBe(0);
    for (const file of ['src/latest/A.kt', 'src/contest.mjs', 'web/page.css']) expect(addedLines(DIFF.replaceAll('src/NewList.kt', file)), file).toBe(2);
  });
});

it('reads a name with a space, after which git writes a tab', () => {
  const spaced = DIFF.replace('+++ b/src/NewList.kt', '+++ b/src/New List.kt\t');
  expect(filesIn(spaced)).toEqual(['src/New List.kt']);
  expect(addedLines(spaced)).toBe(2);
  expect(addedLines(DIFF.replace('+++ b/src/NewList.kt', '+++ b/docs/my notes.md\t'))).toBe(0);
  expect(addedLines(DIFF.replace('+++ b/src/NewList.kt', '+++ /dev/null'))).toBe(0);
});

describe('a finding of the look for things built twice', () => {
  const wrong = (one, places = () => []) => wrongTwice({ findings: [one] }, DIFF, places);

  it('must name both places, and the new one must be in the change', () => {
    expect(problems({ findings: [twice()] }, twiceSchema)).toEqual([]);
    const { existing, ...without } = twice();
    expect(problems({ findings: [without] }, twiceSchema)).toEqual(['form.findings[0].existing is missing']);
    expect(wrong(twice())).toEqual([]);
    expect(wrong(twice({ file: 'src/Other.kt' }))).toEqual([expect.stringContaining('does not touch src/Other.kt')]);
    expect(wrong(twice({ existing: { file: 'src/NewList.kt', line: 7 } }))).toEqual([expect.stringContaining('the same place')]);
    const seen = [];
    wrong(twice(), (places, part) => (seen.push([places[0].file, part]), []));
    expect(seen).toEqual([['src/NewList.kt', undefined], ['src/OldList.kt', '.existing']]);
  });

  it('becomes a finding like any other, with the other place in it, the worst first', () => {
    const both = bothLooks(form(finding()), { findings: [twice()] });
    expect(problems(both, formSchema)).toEqual([]);
    expect(both.findings.map(({ severity, title }) => [severity, title])).toEqual([['major', '♻️ The list with grips exists twice'], ['minor', 'Fails on an empty list']]);
    expect(both.findings[0].why).toContain('`src/OldList.kt:9`');
    const longest = twice({ title: 'x'.repeat(150), why: 'x'.repeat(800), existing: { file: 'x'.repeat(300), line: 99999 } });
    expect(problems(bothLooks(form(), { findings: [longest] }), formSchema)).toEqual([]);
  });

  it('appears once when the other look has it too', () => {
    const same = [
      finding({ title: 'NewList is a second copy of the list', fix: 'Use OldList.kt for it.' }),
      finding({ file: 'src/OldList.kt', title: 'This is copied in src/NewList.kt' }),
      finding({ title: 'This is a second version of the one in OldList.kt', fix: 'Import it.' }),
      finding({ why: 'It does the same job as src/OldList.kt.' }),
      finding({ why: 'The list already exists in OldList.kt.' }),
    ];
    for (const one of same) expect(bothLooks(form(one), { findings: [twice()] }).findings).toEqual([{ ...one, severity: 'major' }]);
    const worse = { ...same[0], severity: 'critical' };
    expect(bothLooks(form(worse), { findings: [twice()] }).findings).toEqual([worse]);
    const inOneFile = twice({ existing: { file: 'src/NewList.kt', line: 90 } });
    expect(bothLooks(form(finding({ line: 88, why: 'It is a copy of the one above.' })), { findings: [inOneFile] }).findings).toHaveLength(1);
  });

  it('stands for one of several between the same two files, the nearest', () => {
    const near = finding({ line: 10, title: 'A copy of the one in OldList.kt' });
    const far = twice({ line: 80, title: 'The rule for moving a row exists twice' });
    const small = twice({ line: 11, severity: 'minor' });
    for (const findings of [[small, far], [far, small]]) {
      const both = bothLooks(form(near), { findings }).findings;
      expect(both.map(({ severity, line }) => [severity, line])).toEqual([['major', 80], ['minor', 10]]);
    }
    const everyOne = [near, { ...near, line: 78 }];
    expect(bothLooks(form(...everyOne), { findings: [small, far] }).findings.map(({ severity, line }) => [severity, line])).toEqual([['major', 78], ['minor', 10]]);
  });

  it('is kept beside a different fault in the same file', () => {
    const others = [finding({ why: 'When the row is already there, it is added again. src/OldList.kt checks for that first.' }), finding({ why: 'With two rows the second one is lost, unlike in src/OldList.kt.' }), finding({ title: 'After a timeout the row of OldList is posted again' }), finding({ title: 'It makes a copy, and MyOldList.kt never closes it' }), finding(), finding({ why: 'Given the rows of OldList it divides by zero.' }), finding({ title: 'It copies the wrong row' }), finding({ file: 'src/Third.kt', title: 'A second copy of OldList and NewList' })];
    for (const one of others) expect(bothLooks(form(one), { findings: [twice()] }).findings).toHaveLength(2);
  });

  it('never makes the form longer than it may be, and drops the least serious', () => {
    const many = bothLooks(form(...Array(20).fill(finding())), { findings: [twice()] });
    expect(problems(many, formSchema)).toEqual([]);
    expect(many.findings[0].severity).toBe('major');
  });
});

it('says in the summary what became of the look, when there is room', () => {
  expect(withNote(form(), 'It failed.').summary).toBe('The change is sound. ♻️ It failed.');
  const full = { ...form(), summary: 'x'.repeat(1000) };
  expect(withNote(full, 'It failed.')).toEqual(full);
});
