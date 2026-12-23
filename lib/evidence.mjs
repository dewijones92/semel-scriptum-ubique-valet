import { extname } from 'node:path';
import { policy } from './form.mjs';
import { withoutComments, withoutFences } from './markdown.mjs';

export const SWITCH = '.github/evidence.json';
export const ARTIFACT = 'evidence-';
export const MB = 1024 * 1024;
const { kinds, maxClaims, maxFileMB } = policy.evidence;
const MAX_ID = 60;
const MIN_TEXT = 10;
const MAX_TEXT = 300;
const SHOWN = 24;
const ID = '[a-z0-9]+(?:-[a-z0-9]+)*';
const SECTION = /^##[ \t]+(?:📸[ \t]*)?Evidence(?:[ \t]*📸)?$/iu;
const NEXT_SECTION = /^#{1,2}[ \t]/;
const CLAIM = new RegExp(`^(?:[-*][ \\t]+)?\`?(${ID})\`?[ \\t]*\\((${Object.keys(kinds).join('|')})\\)[ \\t]*:[ \\t]*(\\S.*)$`);
const NOT_NEEDED = /^(?:[-*][ \t]+)?No evidence needed[ \t]*:[ \t]*(\S.*)$/i;
const MEANT_AS_ONE = /^(?:[-*+]|\d+[.)])[ \t]|^\S+[ \t]*\([^)]*\)[ \t]*:|^No evidence needed/i;
const FILE_NAME = new RegExp(`^${ID}\\.[a-z]+$`);
const FIRST_BYTES = { '.png': '89504e47', '.jpg': 'ffd8ff' };
const EXAMPLE = '"- lock-badge (screenshot): what should be true"';

const fits = (text) => text.length >= MIN_TEXT && text.length <= MAX_TEXT;

function wrongLine(line) {
  const shown = `"${[...line].slice(0, SHOWN).join('')}${line.length > SHOWN ? '…' : ''}"`;
  const claim = CLAIM.exec(line);
  const text = claim?.[3] ?? NOT_NEEDED.exec(line)?.[1];
  if (claim && claim[1].length > MAX_ID) return `${shown}: an id has at most ${String(MAX_ID)} characters`;
  if (text) return `${shown}: say it in ${String(MIN_TEXT)} to ${String(MAX_TEXT)} characters, not ${String(text.length)}`;
  if (/^(?:[-*][ \t]+)?No evidence needed/i.test(line)) return 'write the reason too: "No evidence needed: <reason>"';
  return `${shown} is no claim. Write one line: ${EXAMPLE}`;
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
    const [, id, kind, text] = CLAIM.exec(line) ?? [];
    const reason = NOT_NEEDED.exec(line)?.[1];
    if (id && id.length <= MAX_ID && fits(text)) claims.push({ id, kind, text });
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
  const text = reasons.length > 0 ? `No evidence needed: ${reasons[0]}` : claims.map((claim) => `${claim.id} (${claim.kind}): ${claim.text}`).join('\n');
  return { claims, problems, text };
}

export function namesFor({ id, kind }) {
  return kinds[kind].map((type) => `${id}${type}`);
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
