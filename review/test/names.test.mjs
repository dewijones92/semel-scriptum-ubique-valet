import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changedTexts, cutChange, namesNear, namesOf, wrongNames } from '../names.mjs';

const FILES = {
  'app/res/values/strings.xml': `<resources>
    <string name="destination_library">📚 Library</string>
    <string name="save">Save</string>
    <string name="save_all" tools:ignore="x">Save &amp; close\\u2026</string>
    <string name="cannot">Can\\'t play <b>this</b></string>
    <plurals name="songs"><item quantity="one">%d song</item><item quantity="other">%d songs</item></plurals>
    <string-array name="speeds"><item>Slow</item><item>Very fast</item></string-array>
    <string name="far">Far away</string>
    <string-array name="last"><item>The last one</item></string-array>
</resources>`,
  'app/SavePage.kt': 'fun SavePage() { Text(stringResource(R.string.save)); val hidden = "Not A Text" }',
  'app/Shell.kt': 'fun Shell() { Text(stringResource(R.string.save_all)); SavePage() }',
  'app/Other.kt': 'fun Other() { Text(stringResource(R.string.far)) }',
  'web/page.ts': "export const page = `<h1>Your money</h1><button title=\"Show the graph\">${count > 3 ? 'More of it' : 'Less'}</button>`;",
  'web/odd.js': "const odd = ['&#x110000;', '&#99999999;', 'Odd'];",
  'web/test/page.test.ts': "click('Only in a test');",
};
const folder = mkdtempSync(join(tmpdir(), 'names-'));
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: folder, encoding: 'utf8' }).trim();
let sha;
let names;

beforeAll(() => {
  git('init', '--quiet');
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  git('add', '.');
  git('commit', '--quiet', '-m', 'all');
  sha = git('rev-parse', 'HEAD');
  names = namesOf(git, sha);
});

afterAll(() => rmSync(folder, { recursive: true }));

const wrong = (...steps) => wrongNames({ now: 'Fine.', noticeable: true, steps }, names);

describe('names between quotes', () => {
  it('may be every text of the project, as people read it', () => {
    expect(wrong('Open “📚 Library”.', 'Tap “Library”, then "Save".', 'Tap “Save & close…” or “Save & close...”.', 'It says “Can’t play this”.', 'Tap “Your money.”', 'Tap „Show the graph“ and «More of it».')).toEqual([]);
  });

  it('are refused when they are not there letter for letter, with the texts that come near', () => {
    expect(wrong('Open “📚 Library”.', 'Tap “Save and close”.')).toEqual([expect.stringMatching(/^form\.steps\[1\] has “Save and close” between quotes[\s\S]*Near it: “Save & close…”, “Save”/)]);
    for (const name of ['save', 'Sav', 'Only in a test', 'Quite another']) expect(wrong(`Tap “${name}”.`), name).toHaveLength(1);
    expect(wrongNames({ title: 'The “Magic” page' }, names)).toEqual([expect.stringContaining('form.title has “Magic”')]);
  });

  it('may be in a list of texts, which hides nothing beside it', () => {
    expect(wrong('Choose “Slow”, “Very fast” or “The last one”.')).toEqual([]);
    expect(names.entries).toContainEqual({ key: 'far', text: 'Far away' });
    expect(namesNear(git, sha, ['app/Other.kt'], names, 1000)).toContain('In Other:\n- Far away');
  });

  it('may be one that the change takes away, but not on the way there', () => {
    const both = { ...names, ...changedTexts('--- a/strings.xml\n+++ b/strings.xml\n-    <string name="old">🗣️ Old &amp; gone</string>\n+    <string name="new">New</string>\n') };
    expect(wrongNames({ before: 'There was “🗣️ Old & gone”.', tryThis: 'Look: no “Old & gone”.' }, both)).toEqual([]);
    expect(wrongNames({ before: 'There was “strings.xml”.', steps: ['Tap “Old & gone”.'] }, both)).toHaveLength(2);
  });

  it('may be one that the change writes in code of an app', () => {
    const both = { ...names, ...changedTexts('+++ b/App.swift\n+    Button("Save it all") { saveItAll() }\n') };
    expect(wrongNames({ steps: ['Tap “Save it all”.'] }, both)).toEqual([]);
    expect(wrongNames({ steps: ['Tap “saveItAll”.'] }, both)).toHaveLength(1);
  });

  it('are read whatever stands in the code, and whatever the git settings', () => {
    expect(wrong('Tap “Odd”.')).toEqual([]);
    const loud = (...args) => git('-c', 'grep.lineNumber=true', '-c', 'grep.column=true', '-c', 'color.ui=always', ...args);
    expect(namesOf(loud, sha)).toEqual(names);
    expect(namesNear(loud, sha, ['app/SavePage.kt'], names, 1000)).toBe(namesNear(git, sha, ['app/SavePage.kt'], names, 1000));
  });

  it('leave alone what is in no quotes, and what is not a text', () => {
    expect(wrong("It's the player's Magic page.")).toEqual([]);
    expect(wrongNames({ steps: [], noticeable: false, tryThis: '' }, names)).toEqual([]);
  });

  it('are all refused in a project without texts', () => {
    const empty = { entries: [], texts: [], all: '' };
    expect(wrongNames({ now: 'Tap “Save”.' }, empty)).toEqual([expect.not.stringContaining('Near it')]);
  });
});

describe('the names near a change', () => {
  it('are the main pages, the texts of what changed, and those of what uses it', () => {
    const near = namesNear(git, sha, ['app/SavePage.kt', 'web/page.ts', 'gone.kt'], names, 1000);
    expect(near).toMatch(/In the main pages:\n- 📚 Library\n\nIn SavePage:\n- Save\n\nIn page:\n- [\s\S]*Your money[\s\S]*In Shell, which uses it:\n- Save & close…/);
    expect(near).not.toMatch(/Far away|Only in a test|Not A Text/);
  });

  it('are not more than there is room for', () => {
    expect(namesNear(git, sha, ['app/SavePage.kt'], names, 20)).toBe('In the main pages:\n- 📚 Library\n\nIn SavePage:\n- Save');
    expect(namesNear(git, sha, [], { entries: [] }, 1000)).toBe('');
  });
});

describe('a change that is too long', () => {
  const file = (path, length) => `diff --git a/${path} b/${path}\n+${'x'.repeat(length)}\n`;

  it('is shown whole when it fits', () => {
    const diff = file('a.mjs', 100) + file('b.md', 100);
    expect(cutChange(diff, 1000)).toEqual({ shown: diff, cut: [], left: [] });
  });

  it('uses all the room there is', () => {
    const { shown, cut } = cutChange(file('a.mjs', 5000), 4800);
    expect(shown.length).toBeGreaterThan(4800);
    expect(cut).toEqual(['a.mjs']);
    const three = cutChange(file('a.mjs', 3000) + file('b.mjs', 3000) + file('test/c.mjs', 3000), 8000);
    expect(three).toMatchObject({ cut: ['test/c.mjs'], left: [] });
  });

  it('keeps the code before the notes and the tests, and says what is cut or left out', () => {
    const diff = file('test/a.test.mjs', 3000) + file('notes.md', 900) + file('a.mjs', 5000) + file('b.mjs', 500) + file('c.mjs', 1000);
    const { shown, cut, left } = cutChange(diff, 8000);
    expect([...shown.matchAll(/^diff --git a\/(\S+)/gm)].map(([, path]) => path)).toEqual(['a.mjs', 'b.mjs', 'c.mjs', 'notes.md', 'test/a.test.mjs']);
    expect(cut).toContain('a.mjs');
    expect(shown).toContain('[… the rest of a.mjs is cut off]');
    expect(left).toEqual([]);
    const many = file('a_test.py', 600) + Array.from({ length: 9 }, (_, index) => file(`${String(index)}.py`, 600)).join('');
    expect(cutChange(many, 3200).left).toEqual(['8.py', 'a_test.py']);
  });
});
