import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { partsOf } from '../../lib/evidence.mjs';
import { policy } from '../../lib/form.mjs';

const main = fileURLToPath(new URL('../main.mjs', import.meta.url));
const PNG = Buffer.from('89504e470d0a1a0a00', 'hex');

const REPORT = (name) => `<testsuite><testcase classname="LockTest" name="${name}"/><system-out>noise</system-out></testsuite>`;

function check(fill, reports = {}, { places = 'build/results\n  other/results/  \ngone\n', ...more } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'evidence-'));
  const folder = join(top, 'evidence');
  if (fill) {
    mkdirSync(folder);
    fill(folder);
  }
  for (const [name, text] of Object.entries(reports)) {
    mkdirSync(join(top, name, '..'), { recursive: true });
    writeFileSync(join(top, name), text);
  }
  const output = join(top, 'output');
  const env = { PATH: process.env.PATH, EVIDENCE_FOLDER: folder, EVIDENCE_REPORTS: places, GITHUB_JOB: 'e2e', GITHUB_OUTPUT: output, GITHUB_RUN_ATTEMPT: '1', RUNNER_TEMP: top, ...more };
  const result = spawnSync(process.execPath, [main], { cwd: top, encoding: 'utf8', env });
  const said = existsSync(output) ? readFileSync(output, 'utf8') : '';
  const upload = /^folder=(.*)$/m.exec(said)?.[1];
  return { ...result, output: said, upload: upload ? Object.fromEntries(readdirSync(upload).map((name) => [name, readFileSync(join(upload, name))])) : null };
}

describe('the files an app uploads', () => {
  it('get a name of their own each time, and are kept as long as the policy says', () => {
    const fill = (folder) => writeFileSync(join(folder, 'badge-shows.png'), PNG);
    const [one, two] = [check(fill), check(fill)];
    expect(one.status).toBe(0);
    expect(one.output).toMatch(/^name=evidence-e2e-0-1-[0-9a-f]{8}$/m);
    expect(check(fill, {}, { EVIDENCE_LEG: '3', GITHUB_RUN_ATTEMPT: '2' }).output).toMatch(/^name=evidence-e2e-3-2-[0-9a-f]{8}$/m);
    expect(partsOf(/^name=(.*)$/m.exec(one.output)[1])).toEqual({ job: 'e2e-0', attempt: 1 });
    expect(one.output).toContain(`days=${String(policy.evidence.keepDays)}`);
    expect(two.output).not.toBe(one.output);
    expect(one.upload).toEqual({ 'badge-shows.png': PNG });
  });

  it('hold the results of all tests in one small file, wherever the reports are', () => {
    const fill = (folder) => writeFileSync(join(folder, 'e2e.xml'), REPORT('one'));
    const reports = { 'build/results/deep/TEST-a.xml': REPORT('two'), 'other/results/TEST-b.xml': REPORT('three'), 'other/results/style.xml': '<checkstyle/>', 'other/results/notes.txt': 'x' };
    const { status, upload, stdout } = check(fill, reports);
    expect(status).toBe(0);
    expect(Object.keys(upload)).toEqual(['tests.xml']);
    expect(upload['tests.xml'].toString()).toMatch(/^<testsuite>\n.*"one".*\n.*"two".*\n.*"three".*\n<\/testsuite>\n$/);
    expect(stdout).toContain('3 test result(s)');
    expect(check(null, reports).upload).toHaveProperty(['tests.xml']);
  });

  it('finds the reports by pattern, once each, and never in node_modules or .git', () => {
    const at = ['build/results/a.xml', 'app/build/results/b.xml', 'core/my player/build/results/deep/c.xml', 'app/build/other/d.xml', 'app/rebuild/results/e.xml', 'node_modules/x/build/results/f.xml', 'app/node_modules/build/results/g.xml', '.git/build/results/h.xml'];
    const reports = Object.fromEntries(at.map((path) => [path, REPORT(/(\w)\.xml$/.exec(path)[1])]));
    const found = (places) => [...(check(null, reports, { places }).upload?.['tests.xml'] ?? '').toString().matchAll(/name="(\w)"/g)].map(([, name]) => name).sort().join('');
    const expected = {
      '.': 'abcde',
      './': 'abcde',
      '**/build/results': 'abc',
      './**/build/results/': 'abc',
      '**/build/results\napp/build/results': 'abc',
      'app/**': 'bde',
      '*/build/results': 'b',
      'core/my player/build/results': 'c',
      '**/results/*.xml': 'abe',
      'app/*/results': 'be',
      '**/gone': '',
      '**/build.results': '',
    };
    for (const [places, names] of Object.entries(expected)) expect(found(places), places).toBe(names);
  });

  it('says which pattern found nothing', () => {
    expect(check(null, {}, { places: '**/gone' }).stdout).toContain('nothing fits **/gone');
  });

  it('may be none, which it says', () => {
    for (const fill of [null, () => undefined]) expect(check(fill)).toMatchObject({ status: 0, output: '', stdout: expect.stringContaining('nothing to upload') });
  });

  it('are refused by name when anything is wrong', () => {
    const wrong = {
      'Badge.png': (folder) => writeFileSync(join(folder, 'Badge.png'), PNG),
      'clip.mp4': (folder) => writeFileSync(join(folder, 'clip.mp4'), PNG),
      'style.xml': (folder) => writeFileSync(join(folder, 'style.xml'), '<checkstyle/>'),
      'fake.png': (folder) => writeFileSync(join(folder, 'fake.png'), 'text'),
      sub: (folder) => mkdirSync(join(folder, 'sub')),
      'link.txt': (folder) => symlinkSync('/etc/hostname', join(folder, 'link.txt')),
      'too many': (folder) => Array.from({ length: policy.evidence.maxFiles + 1 }, (_, index) => writeFileSync(join(folder, `f${String(index)}.txt`), 'x')),
      'together': (folder) => ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => writeFileSync(join(folder, `${name}.txt`), Buffer.alloc(policy.evidence.maxFileMB * 1024 * 1024, 'x'))),
    };
    for (const [name, fill] of Object.entries(wrong)) {
      const { status, output, stderr } = check(fill);
      expect(status, name).toBe(1);
      expect(output).toBe('');
      expect(stderr).toContain(name);
    }
  });
});
