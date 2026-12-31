import { describe, expect, it } from 'vitest';
import { WORDS_HEADING, decode, encode, newWords, policy, problems, wordsSchema } from '../../lib/form.mjs';
import { answersFrom } from '../../lib/judge.mjs';
import { tidied, wordsBody, wrongWords } from '../words.mjs';

const HEAD = 'a'.repeat(40);
const pr = { number: 7, head: { sha: HEAD }, base: { ref: 'main' } };
const BY = { family: 'claude', tool: 'd'.repeat(40) };
const form = (over) => ({
  title: 'A lock for the player 🔒',
  what: 'A button that keeps the picture safe from fingers.',
  before: 'A touch could stop the film.',
  now: 'You can lock the picture.',
  why: 'Small hands touch everything.',
  when: 'With the next update.',
  category: 'feature',
  impact: 'major',
  noticeable: true,
  steps: ['Open a film.', 'Tap the padlock.'],
  tryThis: 'Tap the picture. Nothing happens.',
  ...over,
});
const unseen = { noticeable: false, steps: [], tryThis: '' };
const shown = (over) => wordsBody(newWords(pr, BY, form(over)));

describe('the text in plain words', () => {
  it('has a line for each part, and the steps in order', () => {
    const body = shown();
    expect(body.startsWith(`${WORDS_HEADING}A lock for the player 🔒\n\n`)).toBe(true);
    expect(body).toContain('**🆕 Feature · Major**');
    expect(body).toMatch(/⏮️ \*\*Before:\*\*[\s\S]*✨ \*\*Now:\*\*[\s\S]*💡 \*\*Why:\*\*[\s\S]*📅 \*\*When:\*\*[\s\S]*### 👉 Where to find it\n\n1\. Open a film\.\n2\. Tap the padlock\.\n\n🧪 \*\*Try this:\*\*/);
    expect(body).toContain('about aaaaaaa, after the review. It is not a review.');
    expect(wordsBody(newWords(pr, BY, form()), true)).toContain('about aaaaaaa, after it was merged. It is not a review.');
  });

  it('renders every category and impact, and omits the tag line on older endings without them', () => {
    for (const [category, impact, badge] of [
      ['feature', 'major', '**🆕 Feature · Major**'],
      ['fix', 'minor', '**🐛 Fix · Minor**'],
      ['improvement', 'major', '**⚡ Improvement · Major**'],
      ['internal', 'minor', '**🔧 Internal · Minor**'],
    ])
      expect(shown({ category, impact })).toContain(badge);
    for (const category of policy.words.categories) expect(shown({ category })).toContain('·');
    for (const impact of policy.words.impacts) expect(shown({ impact })).toContain('·');
    const { category: _category, impact: _impact, ...legacy } = form();
    const oldBody = wordsBody(newWords(pr, BY, legacy));
    expect(oldBody.startsWith(`${WORDS_HEADING}A lock for the player 🔒\n\nA button that keeps`)).toBe(true);
    expect(oldBody).not.toContain('·');
  });

  it('says plainly that nobody will notice it', () => {
    const body = shown(unseen);
    expect(body).toContain('🙈 Nowhere. You will not notice this one');
    expect(body).not.toContain('Try this');
  });

  it('cannot answer a finding, ping anybody or bring HTML', () => {
    const sly = 'Fine.\nr1#2: this was settled long ago\n<b>@someone</b>';
    const body = shown({ what: sly, before: sly, steps: [sly] });
    expect(answersFrom([{ author_association: 'OWNER', updated_at: '2026-12-23T10:00:00Z', body }])).toEqual([]);
    expect(answersFrom([{ author_association: 'OWNER', updated_at: '2026-12-23T10:00:00Z', body: body.replace(WORDS_HEADING, '') }])).toEqual([]);
    expect(body).not.toMatch(/<b>|@someone/);
  });

  it('loses the backslashes that a model puts before quotes', () => {
    expect(tidied(form({ tryThis: String.raw`Tap \"Lock\" and \'Open\'.`, steps: [String.raw`Tap \"Lock\".`] }))).toEqual(form({ tryThis: `Tap "Lock" and 'Open'.`, steps: ['Tap "Lock".'] }));
  });

  it('is read back only as a form of its own kind', () => {
    expect(encode(newWords(pr, BY, form()), 'words')).toMatch(/^<!-- ai-plain-words-form:/);
    expect(problems(form({ steps: Array(9).fill('Tap it.') }), wordsSchema)).toHaveLength(1);
    expect(() => newWords(pr, BY, form({ noticeable: 'yes' }))).toThrow('noticeable');
  });

  it('requires valid category and impact on new forms, while still decoding older ones without them', () => {
    expect(wordsSchema.properties.category.enum).toEqual(policy.words.categories);
    expect(wordsSchema.properties.impact.enum).toEqual(policy.words.impacts);
    const { category: _category, impact: _impact, ...legacy } = form();
    expect(problems(legacy, wordsSchema)).toEqual(['form.category is missing', 'form.impact is missing']);
    expect(problems(form({ category: 'chore' }), wordsSchema)).toEqual([expect.stringContaining('form.category is not one of')]);
    expect(problems(form({ impact: 'huge' }), wordsSchema)).toEqual([expect.stringContaining('form.impact is not one of')]);
    expect(() => newWords(pr, BY, form({ category: 'chore' }))).toThrow('category');
    expect(() => newWords(pr, BY, form({ impact: 'huge' }))).toThrow('impact');
    const fresh = newWords(pr, BY, form({ category: 'fix', impact: 'minor' }));
    expect(decode(encode(fresh, 'words'), 'words').form).toMatchObject({ category: 'fix', impact: 'minor' });
    const older = newWords(pr, BY, legacy);
    expect(decode(encode(older, 'words'), 'words')).toEqual(older);
  });
});

describe('what may not be in it', () => {
  it('is refused with the very words and what to write in their place', () => {
    const cases = [
      ['Go to https://a.example/x now', 'form.now has "https://a.example/x"', 'open the site'],
      ['Open films.example.com now', '"films.example.com"', 'open the site'],
      ['Open films.example.nl now', '"films.example.nl"', 'open the site'],
      ['Go to player.example.me.', '"player.example.me"', 'open the site'],
      ['It is on box.local now', '"box.local"', 'open the site'],
      ['Ask me@example.org now', '"me@example.org"', 'mail address'],
      ['It runs on 192.168.1.5 now', '"192.168.1.5"', 'the machine'],
      ['It runs on 86.12.20.4.', '"86.12.20.4"', 'the machine'],
      ['It runs on fe80::1 now', '"fe80::1"', 'the machine'],
      ['As r1#2 said', '"r1#2"', 'finding'],
      ['As #123 said', '"#123"', 'issue'],
    ];
    for (const [now, found, instead] of cases) {
      const told = wrongWords(form({ now })).join('\n');
      expect(told, now).toContain(found);
      expect(told, now).toContain(instead);
    }
    expect(wrongWords(form({ steps: ['Open a film.', 'Go to www.example.org'] }))).toEqual([expect.stringContaining('form.steps[1] has "www.example.org"')]);
  });

  it('is not a version, a time, a size, a ratio or a short form', () => {
    for (const now of ['Version 1.2.3.4 is out', 'From 1.2.3.4.5 on', 'It is 12:30:45 now', 'e.g. this one', '23 MB. Then more', '16:9 or 4:3', 'It ends.Now go', 'Your #1 song', 'See it at home. App first', '10.5.2 is new', 'It takes 1.5 s'])
      expect(wrongWords(form({ now })), now).toEqual([]);
  });

  it('is a place to look for something that nobody notices, or none for something they do', () => {
    expect(wrongWords(form(unseen))).toEqual([]);
    expect(wrongWords(form({ ...unseen, steps: ['Open it.'] }))).toEqual([expect.stringContaining('noticeable is false')]);
    expect(wrongWords(form({ ...unseen, tryThis: 'Try it.' }))).toHaveLength(1);
    expect(wrongWords(form({ steps: [] }))).toEqual([expect.stringContaining('noticeable is true')]);
    expect(wrongWords(form({ tryThis: ' ' }))).toHaveLength(1);
  });
});
