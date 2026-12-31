import { WORDS_HEADING, policy } from '../lib/form.mjs';
import { plain, short } from '../lib/judge.mjs';

const NUMBER = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const REFUSED = [
  [/https?:\/\/\S+|\bwww\.\S+|\b[a-z0-9][a-z0-9.-]*\.(?:com|org|net|io|dev|app|uk|eu|de|nl|fr|me|tv|co|xyz|info|cloud|site|online|page|link|local|lan|home|internal|arpa)\b(?!\w)/i, 'a web address. Say "open the site" and name the page'],
  [/[^\s@]+@[^\s@]+\.[a-z]{2,}/i, 'a mail address. Leave it out'],
  [new RegExp(`(?<![\\d.])(?:[1-9]\\d|1\\d\\d|2[0-4]\\d|25[0-5])(?:\\.${NUMBER}){3}(?![\\d.]*\\d)`), 'the address of a machine. Say what the machine is'],
  [/\b(?:[0-9a-f]{1,4}:){4,}[0-9a-f:]*|\b[0-9a-f]{1,4}::[0-9a-f]+/i, 'the address of a machine. Say what the machine is'],
  [/\br\d+#\d+/i, 'the id of a finding. Leave it out'],
  [/(?<!\w)#\d{2,}/, 'the number of an issue. Say what it is about'],
];

export function refusedIn(name, text) {
  return REFUSED.flatMap(([pattern, what]) => {
    const found = pattern.exec(text)?.[0];
    return found ? [`form.${name} has "${found}", which looks like ${what}`] : [];
  });
}

export function wrongWords(form) {
  const texts = Object.entries(form).flatMap(([name, value]) =>
    typeof value === 'string' ? [[name, value]] : Array.isArray(value) ? value.map((step, index) => [`${name}[${String(index)}]`, step]) : [],
  );
  const refused = texts.flatMap(([name, text]) => refusedIn(name, text));
  const { noticeable, steps, tryThis } = form;
  if (noticeable && (steps.length === 0 || tryThis.trim() === '')) refused.push('form.noticeable is true, so give the steps and one thing to try');
  if (!noticeable && (steps.length > 0 || tryThis.trim() !== '')) refused.push('form.noticeable is false, so leave steps and tryThis empty');
  return refused;
}

const withoutEscapes = (value) => (typeof value === 'string' ? value.replace(/\\(["'])/g, '$1') : Array.isArray(value) ? value.map(withoutEscapes) : value);

export function tidied(form) {
  return Object.fromEntries(Object.entries(form).map(([name, value]) => [name, withoutEscapes(value)]));
}

const CATEGORY_LABELS = {
  feature: '🆕 Feature',
  fix: '🐛 Fix',
  improvement: '⚡ Improvement',
  internal: '🔧 Internal',
};
const IMPACT_LABELS = {
  major: 'Major',
  minor: 'Minor',
};
const labelFor = (labels, key) => (Object.hasOwn(labels, key) ? labels[key] : null);

export function wordsBody({ form, commit, reviewer }, merged = false, readAt = null) {
  const { title, what, before, now, why, when, category, impact, noticeable, steps, tryThis } = form;
  const tags = [labelFor(CATEGORY_LABELS, category), labelFor(IMPACT_LABELS, impact)].filter(Boolean);
  const where = noticeable
    ? [steps.map((step, index) => `${String(index + 1)}. ${plain(step)}`).join('\n'), `🧪 **Try this:** ${plain(tryThis)}`]
    : ['🙈 Nowhere. You will not notice this one: only those who build it do.'];
  const review = readAt ? `the review of ${short(readAt)}, since which only the base branch was merged in` : 'the review';
  return [
    `${WORDS_HEADING}${plain(title)}`,
    ...(tags.length > 0 ? [`**${tags.join(' · ')}**`] : []),
    plain(what),
    `⏮️ **Before:** ${plain(before)}`,
    `✨ **Now:** ${plain(now)}`,
    `💡 **Why:** ${plain(why)}`,
    `📅 **When:** ${plain(when)}`,
    '### 👉 Where to find it',
    ...where,
    `<sub>Written by ${policy.reviewers[reviewer.family].name} about ${short(commit)}, after ${merged ? 'it was merged' : review}. It is not a review.</sub>`,
  ].join('\n\n');
}
