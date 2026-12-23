import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { policy } from '../../lib/form.mjs';

const main = fileURLToPath(new URL('../main.mjs', import.meta.url));
const PNG = Buffer.from('89504e470d0a1a0a00', 'hex');

function check(fill) {
  const top = mkdtempSync(join(tmpdir(), 'evidence-'));
  const folder = join(top, 'evidence');
  if (fill) {
    mkdirSync(folder);
    fill(folder);
  }
  const output = join(top, 'output');
  const result = spawnSync(process.execPath, [main], { encoding: 'utf8', env: { PATH: process.env.PATH, EVIDENCE_FOLDER: folder, GITHUB_JOB: 'e2e', GITHUB_OUTPUT: output } });
  return { ...result, output: existsSync(output) ? readFileSync(output, 'utf8') : '' };
}

describe('the files an app uploads', () => {
  it('get a name of their own each time, and are kept as long as the policy says', () => {
    const fill = (folder) => writeFileSync(join(folder, 'badge-shows.png'), PNG);
    const [one, two] = [check(fill), check(fill)];
    expect(one.status).toBe(0);
    expect(one.output).toMatch(/^name=evidence-e2e-[0-9a-f]{8}\ndays=\d+\n$/);
    expect(one.output).toContain(`days=${String(policy.evidence.keepDays)}`);
    expect(two.output).not.toBe(one.output);
  });

  it('may be none, which it says', () => {
    for (const fill of [null, () => undefined]) expect(check(fill)).toMatchObject({ status: 0, output: '', stdout: expect.stringContaining('nothing to upload') });
  });

  it('are refused by name when anything is wrong', () => {
    const wrong = {
      'Badge.png': (folder) => writeFileSync(join(folder, 'Badge.png'), PNG),
      'clip.mp4': (folder) => writeFileSync(join(folder, 'clip.mp4'), PNG),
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
