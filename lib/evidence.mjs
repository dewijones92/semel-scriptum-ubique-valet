import { randomBytes } from 'node:crypto';
import { extname } from 'node:path';
import { policy } from './form.mjs';
import { withoutComments, withoutFences } from './markdown.mjs';

export const SWITCH = '.github/evidence.json';
export const MB = 1024 * 1024;
export const TESTS = 'tests.xml';
const { files: kinds, maxClaims, maxFileMB } = policy.evidence;
const MAX_ID = 60;
const MIN_TEXT = 10;
const MAX_TEXT = 300;
const SHOWN = 24;
const ID = '[a-z0-9]+(?:-[a-z0-9]+)*';
const SECTION = /^##[ \t]+(?:📸[ \t]*)?Evidence(?:[ \t]*📸)?$/iu;
const NEXT_SECTION = /^#{1,2}[ \t]/;
const CLAIM = new RegExp(
  `^(?:[-*][ \\t]+)?\`?(${ID})\`?[ \\t]*\\((?:(${Object.keys(kinds).join('|')})|test[ \\t]+["“]([^"“”]{5,200})["”])\\)[ \\t]*:[ \\t]*(\\S.*)$`,
);
const TEST_WITHOUT_NAME = /^[^(]*\(test\b/;
const NOT_NEEDED = /^(?:[-*][ \t]+)?No evidence needed[ \t]*:[ \t]*(\S.*)$/i;
const MEANT_AS_ONE = /^(?:[-*+]|\d+[.)])[ \t]|^\S+[ \t]*\(.*\)[ \t]*:|^No evidence needed/i;
const FILE_NAME = new RegExp(`^${ID}\\.[a-z]+$`);
const FIRST_BYTES = { '.png': '89504e47', '.jpg': 'ffd8ff' };
const EXAMPLE = '"- lock-badge (screenshot): what should be true"';

const fits = (text) => text.length >= MIN_TEXT && text.length <= MAX_TEXT;

function wrongLine(line) {
  const shown = `"${[...line].slice(0, SHOWN).join('')}${line.length > SHOWN ? '…' : ''}"`;
  const claim = CLAIM.exec(line);
  const text = claim?.[4] ?? NOT_NEEDED.exec(line)?.[1];
  if (claim && claim[1].length > MAX_ID) return `${shown}: an id has at most ${String(MAX_ID)} characters`;
  if (text) return `${shown}: say it in ${String(MIN_TEXT)} to ${String(MAX_TEXT)} characters, not ${String(text.length)}`;
  if (TEST_WITHOUT_NAME.test(line)) return `${shown}: say which test, in 5 characters or more: (test "part of its name")`;
  if (/^(?:[-*][ \t]+)?No evidence needed/i.test(line)) return 'write the reason too: "No evidence needed: <reason>"';
  return `${shown} is no claim. Write one line: ${EXAMPLE}`;
}

export function artifactName(job, leg, attempt) {
  return `evidence-${job}-${leg}-${attempt}-${randomBytes(4).toString('hex')}`;
}

export function partsOf(name) {
  const [, job, attempt] = /^evidence-([\w-]+-\d+)-(\d+)-[0-9a-f]{8}$/.exec(name) ?? [];
  return job ? { job, attempt: Number(attempt) } : null;
}

export function labelOf({ kind, test }) {
  return test ? `${kind} "${test}"` : kind;
}

export function lineOf(claim) {
  return `${claim.id} (${labelOf(claim)}): ${claim.text}`;
}

export function textOf(claims) {
  return claims.map(lineOf).join('\n');
}

export function claimsFrom(body) {
  const lines = withoutFences(withoutComments(body ?? '')).split('\n').map((line) => line.trim());
  const starts = lines.flatMap((line, index) => (SECTION.test(line) ? [index] : []));
  const claims = [];
  const reasons = [];
  const problems = [];
  const rest = lines.slice((starts[0] ?? lines.length) + 1);
  const end = rest.findIndex((line) => NEXT_SECTION.test(line));
  let goesOn = false;
  for (const line of end < 0 ? rest : rest.slice(0, end)) {
    const [, id, kind, test, text] = CLAIM.exec(line) ?? [];
    const reason = NOT_NEEDED.exec(line)?.[1];
    if (id && id.length <= MAX_ID && fits(text)) claims.push(test ? { id, kind: 'test', test, text } : { id, kind, text });
    else if (reason && fits(reason)) reasons.push(reason);
    else if (line && (goesOn || MEANT_AS_ONE.test(line))) problems.push(wrongLine(line));
    goesOn = line !== '' && (goesOn || MEANT_AS_ONE.test(line));
  }
  const twice = claims.find(({ id }, index) => claims.findIndex((other) => other.id === id) !== index);
  if (starts.length > 1) problems.unshift('keep one "## 📸 Evidence" section, not several');
  if (problems.length === 0 && claims.length + reasons.length === 0)
    problems.push(`add "## 📸 Evidence" with ${EXAMPLE} or "No evidence needed: <reason>"`);
  if (twice) problems.push(`two claims are called "${[...twice.id].slice(0, SHOWN).join('')}": give each its own id`);
  if (claims.length > maxClaims) problems.push(`${String(claims.length)} claims are too many: keep the ${String(maxClaims)} that matter most`);
  if (reasons.length > 1 || (reasons.length > 0 && claims.length > 0)) problems.push('write either claims or one "No evidence needed: <reason>", not both');
  const text = reasons.length > 0 ? `No evidence needed: ${reasons[0]}` : textOf(claims);
  return { claims, problems, text };
}

export function namesFor({ id, kind }) {
  return kinds[kind].map((type) => `${id}${type}`);
}

export function wantedFor(claim) {
  return claim.test ? `a test called "${claim.test}" in a report` : namesFor(claim).join(' or ');
}

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', nbsp: ' ' };
const ATTRIBUTES = `(?:[^<>"']|"[^"<]*"|'[^'<]*')*`;

function placesOf(name, text) {
  const start = new RegExp(`<${name}\\b${ATTRIBUTES}>`, 'g');
  const close = `</${name}>`;
  const places = [];
  for (let found = start.exec(text); found; found = start.exec(text)) {
    if (!found[0].endsWith('/>')) {
      const end = text.indexOf(close, start.lastIndex);
      if (end < 0) break;
      start.lastIndex = end + close.length;
    }
    places.push([found.index, start.lastIndex]);
  }
  return places;
}

function without(name, text) {
  const places = placesOf(name, text);
  return places.map(([start], index) => text.slice(places[index - 1]?.[1] ?? 0, start)).join('') + text.slice(places.at(-1)?.[1] ?? 0);
}

export function unescaped(text) {
  return text.replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|(\w+));/gi, (all, decimal, hex, name) =>
    name ? (ENTITIES[name] ?? all) : String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16)),
  );
}

function attribute(test, name) {
  const [, double, single] = new RegExp(`^<testcase\\b${ATTRIBUTES}?\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(test) ?? [];
  return unescaped(double ?? single ?? '');
}

export function testsIn(report) {
  const quiet = without('system-err', without('system-out', report));
  return placesOf('testcase', quiet).map(([start, end]) => quiet.slice(start, end));
}

export function testsCalled(report, name) {
  return testsIn(report).filter((test) => `${attribute(test, 'classname')}.${attribute(test, 'name')}`.includes(name));
}

export function reportOf(tests) {
  return `<testsuite>\n${tests.join('\n')}\n</testsuite>\n`;
}

export function fileProblem(name, content) {
  const type = extname(name);
  const types = [...new Set(Object.values(kinds).flat())];
  if (!FILE_NAME.test(name) || !types.includes(type))
    return `${JSON.stringify(name)} has a wrong name: use the id of its claim and one of ${types.join(', ')}, such as lock-badge.png`;
  if (content.length === 0) return `${name} is empty`;
  if (content.length > maxFileMB * MB) return `${name} is ${(content.length / MB).toFixed(2)} MB, over the ${String(maxFileMB)} MB limit`;
  if (!content.toString('hex', 0, 4).startsWith(FIRST_BYTES[type] ?? '')) return `${name} is not a ${type} picture`;
  return null;
}
