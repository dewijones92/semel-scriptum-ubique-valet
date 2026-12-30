import { unescaped } from '../lib/evidence.mjs';
import { NOT_TESTS, isTest } from './tests.mjs';

const RESOURCES = [':(glob)**/res/values/*.xml'];
const CODE = ['kt', 'java', 'dart', 'swift', 'html', 'js', 'mjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'py', 'sh'];
const WITH_WORDS_IN_IT = ['dart', 'html', 'js', 'mjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'py', 'sh'];
const KEY = '(R\\.(string|plurals|array)\\.|@(string|array)/)[A-Za-z0-9_]+';
const ENTRY = /<(string-array|string|plurals)(?=\s)[^>]*?\bname="(\w+)"[^>]*>([\s\S]*?)<\/\1>/g;
const LITERAL = /(["'`])((?:(?!\1)[^\\\n]|\\.){3,120})\1|>([^<>{}\n]{3,120})</g;
const LIKE_A_TEXT = /^(?=.*\p{Ll})[\p{Lu}\p{Extended_Pictographic}]/u;
const MAIN_PAGE = /^(?:destination|tab|nav)_/;
const QUOTED = /[“”"„«]([^“”"„«»]+)[“”"»]/g;
const MAX_CHANGED = 40;
const MAX_NEAR = 15;
const MAX_NAME = 80;
const MAX_NAMES = 25;
const NEAREST = 5;
const SHARE_OF_ONE_FILE = 1 / 8;
const TOO_LITTLE = 400;

const withoutTags = (text) => text.replace(/<\/?[a-z][^<>\n]*>/gi, ' ');

export function asRead(text) {
  return unescaped(text)
    .replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)))
    .replace(/\\n/g, ' ')
    .replace(/\\(["'@?])/g, '$1')
    .replace(/’/g, "'")
    .replace(/\.\.\./g, '…')
    .replace(/\ufe0f/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function grep(git, ...args) {
  try {
    return git('-c', 'grep.lineNumber=false', '-c', 'grep.column=false', '-c', 'core.quotePath=false', 'grep', '--no-color', '-I', ...args).split('\n').filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

const everyLine = (git, sha, paths) => grep(git, '-h', '-e', '', sha, '--', ...paths).join('\n');

function literalsIn(content) {
  return [...content.matchAll(LITERAL)]
    .flatMap(([, , quoted, between]) => (quoted?.includes('<') ? literalsIn(quoted) : [asRead(quoted ?? between)]))
    .filter((text) => LIKE_A_TEXT.test(text));
}

export function namesOf(git, sha) {
  const entries = [...everyLine(git, sha, RESOURCES).matchAll(ENTRY)].flatMap(([, , key, inside]) => inside.split('</item>').map((one) => ({ key, text: asRead(withoutTags(one)) }))).filter(({ text }) => text);
  const code = everyLine(git, sha, [...WITH_WORDS_IN_IT.map((kind) => `*.${kind}`), ...NOT_TESTS]);
  const texts = [...new Set([...entries.map(({ text }) => text), ...literalsIn(code)])];
  return { entries, texts, all: [...entries.map(({ text }) => text), asRead(code), asRead(withoutTags(code))].join('\n') };
}

function linesWith(sign, diff) {
  return diff.split('\n').filter((line) => line.startsWith(sign) && !line.startsWith(`${sign.repeat(3)} `)).map((line) => line.slice(1)).join('\n');
}

export function changedTexts(diff) {
  const [gone, added] = ['-', '+'].map((sign) => linesWith(sign, diff));
  return { gone: [gone, withoutTags(gone)].map(asRead).join('\n'), added: literalsIn(added).join('\n') };
}

function stands(name, all) {
  if (!all.includes(name)) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(all);
}

function nearest(name, texts) {
  const words = [...name.toLowerCase().matchAll(/[\p{L}\p{N}]{3,}/gu)].map(([word]) => word);
  const near = (text) => words.filter((word) => text.toLowerCase().includes(word)).length;
  return texts
    .map((text) => ({ text, near: near(text) }))
    .filter((one) => one.near > 0)
    .sort((a, b) => b.near - a.near || a.text.length - b.text.length)
    .slice(0, NEAREST)
    .map(({ text }) => `“${text}”`);
}

export function wrongNames(form, { texts, all, gone = '', added = '' }) {
  const standsIn = (field, name) => stands(name, all) || stands(name, added) || (field !== 'steps' && stands(name, gone));
  return Object.entries(form)
    .flatMap(([field, value]) => [value].flat().map((text, index) => [field, Array.isArray(value) ? `${field}[${String(index)}]` : field, text]))
    .filter(([, , text]) => typeof text === 'string')
    .flatMap(([field, at, text]) =>
      [...text.matchAll(QUOTED)].flatMap(([, name]) => {
        const said = asRead(name);
        if ([said, said.replace(/[.,;:!?]+$/, '')].some((one) => standsIn(field, one))) return [];
        const near = nearest(said, texts);
        return [`form.${at} has “${name}” between quotes, and no text of the project says that letter for letter${near.length > 0 ? `. Near it: ${near.join(', ')}` : ''}. Take one that is there, or say it in your own words without quotes`];
      }),
    );
}

const nameOf = (path) => path.split('/').at(-1).replace(/\.\w+$/, '');
const isCode = (path) => CODE.includes(path.split('.').at(-1)) && !isTest(path);

function keysIn(git, sha, paths) {
  if (paths.length === 0) return [];
  return grep(git, '-o', '-E', '-e', KEY, sha, '--', ...paths.map((path) => `:(literal)${path}`)).map((line) => {
    const [, path, key] = line.split(':');
    return { path, key: key.split(/[./]/).at(-1) };
  });
}

export function namesNear(git, sha, changed, { entries }, most) {
  const known = new Map();
  for (const { key, text } of entries) known.set(key, [...(known.get(key) ?? []), text]);
  const code = changed.filter(isCode).slice(0, MAX_CHANGED);
  const names = [...new Set(code.map(nameOf))].filter((name) => name.length > 4).slice(0, MAX_NAMES);
  const near = names.length === 0 ? [] : grep(git, '-l', '-w', '-F', ...names.flatMap((name) => ['-e', name]), sha, '--', ...CODE.map((kind) => `*.${kind}`), ...NOT_TESTS)
    .map((line) => line.slice(line.indexOf(':') + 1))
    .filter((path) => !changed.includes(path));
  const keys = keysIn(git, sha, [...code, ...near]);
  const readIn = (path) => keys.filter((one) => one.path === path).flatMap(({ key }) => known.get(key) ?? []);
  const written = (path) => (WITH_WORDS_IN_IT.includes(path.split('.').at(-1)) ? literalsIn(everyLine(git, sha, [`:(literal)${path}`])) : []);
  const groups = [
    ['the main pages', entries.filter(({ key }) => MAIN_PAGE.test(key)).map(({ text }) => text)],
    ...code.map((path) => [nameOf(path), [...readIn(path), ...written(path)]]),
    ...near.map((path) => [`${nameOf(path)}, which uses it`, readIn(path)]).filter(([, texts]) => texts.length > 0).slice(0, MAX_NEAR),
  ];
  const told = new Set();
  let left = most;
  return groups.flatMap(([title, texts]) => {
    const lines = [`In ${title}:`];
    for (const text of texts) {
      if (!text || text.length > MAX_NAME || told.has(text) || left < text.length + 3) continue;
      told.add(text);
      left -= text.length + 3;
      lines.push(`- ${text}`);
    }
    return lines.length > 1 ? [lines.join('\n')] : [];
  }).join('\n\n');
}

const rank = (path) => (isTest(path) ? 2 : /\.(?:md|txt|svg|lock)$/.test(path) ? 1 : 0);

export function cutChange(diff, most) {
  const files = diff.split(/^(?=diff --git )/m).filter(Boolean).map((text) => ({ text, path: /^diff --git .* b\/(.*)$/m.exec(text)?.[1] ?? '' }));
  if (diff.length <= most) return { shown: diff, cut: [], left: [] };
  const each = Math.floor(most * SHARE_OF_ONE_FILE);
  let room = most;
  const take = (length) => {
    const taken = Math.min(length, room);
    room -= taken;
    return taken;
  };
  const first = files.sort((a, b) => rank(a.path) - rank(b.path)).map((file) => {
    const length = Math.min(file.text.length, each);
    return { ...file, shown: Math.min(length, room) < Math.min(file.text.length, TOO_LITTLE) ? 0 : take(length) };
  });
  const all = first.map((file) => ({ ...file, shown: file.shown > 0 ? file.shown + take(file.text.length - file.shown) : 0 }));
  const left = all.filter(({ shown }) => shown === 0);
  const cut = all.filter(({ shown, text }) => shown > 0 && shown < text.length);
  const told = all.map((file) => `${file.text.slice(0, file.shown)}${cut.includes(file) ? `\n[… the rest of ${file.path} is cut off]\n` : ''}`);
  return { shown: told.join(''), cut: cut.map(({ path }) => path), left: left.map(({ path }) => path) };
}
