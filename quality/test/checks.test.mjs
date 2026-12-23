import { describe, expect, it } from 'vitest';
import {
  descriptionProblems,
  linkProblems,
  secretProblems,
  sizeProblems,
  titleProblems,
} from '../checks.mjs';

const TEMPLATE = '## What and why\n\n<!-- say it -->\n\n## Checklist\n\n- [ ] Docs updated in the same change, all of them, every time\n';

describe('the title', () => {
  it('is a Conventional Commit, with emojis welcome', () => {
    for (const title of ['feat: add it', 'fix(web/ui)!: stop it', 'feat: 🎹 new keys', 'Revert "feat: add it"'])
      expect(titleProblems(title)).toEqual([]);
    for (const title of ['Add it', 'feat:add it', 'feature: add it', 'fix: ', 'Fix: it now']) expect(titleProblems(title)).toHaveLength(1);
  });
});

describe('the description', () => {
  it('needs words of its own beyond the template, ticked or not', () => {
    expect(descriptionProblems('', TEMPLATE)).toHaveLength(1);
    expect(descriptionProblems(TEMPLATE.replace('[ ]', '[x]'), TEMPLATE)).toHaveLength(1);
    expect(descriptionProblems(`${TEMPLATE}\n<!-- ${'x'.repeat(80)} -->`, TEMPLATE)).toHaveLength(1);
    expect(descriptionProblems(`${TEMPLATE}\nThe freezer now stops new sessions at 98% as well.`, TEMPLATE)).toEqual([]);
  });
});

describe('tracked files', () => {
  it('are under 5 MB unless the repository says otherwise', () => {
    const sizes = { 'a.bin': 6 * 1024 * 1024, 'b.bin': 5 * 1024 * 1024 };
    expect(sizeProblems(sizes)).toHaveLength(1);
    expect(sizeProblems(sizes, { 'a.bin': 10 })).toEqual([]);
  });

  it('are never secrets or local settings', () => {
    const paths = ['deploy.pem', 'app/.env', '.env.local', 'a/release.KEY', 'ssh/id_ed25519', '.env.example', 'src/keys.ts', 'monkey', 'id_ed25519.pub'];
    expect(secretProblems(paths)).toHaveLength(5);
  });

  it('link only to files that exist', () => {
    const exists = (path) => ['docs/b.md', 'c d.md'].includes(path);
    const good = '[b](b.md#x) [c](../c%20d.md) [root](/docs/b.md) [web](https://x.test) [mail](mailto:a@b.c) [here](#x)';
    expect(linkProblems('docs/a.md', good, exists)).toEqual([]);
    expect(linkProblems('docs/a.md', '```\n[no](gone.md)\n```\n`[no](gone.md)`', exists)).toEqual([]);
    expect(linkProblems('docs/a.md', '[no](gone.md)', exists)).toHaveLength(1);
    expect(linkProblems('docs/a.md', '[no](100%.md)', exists)).toHaveLength(1);
  });
});
