import { basename } from 'node:path';
import { formSchema, policy } from '../lib/form.mjs';

const NOT_BUILT = /\.(?:md|txt|json|ya?ml|toml|properties|svg|xml|lock)$|(?:^|\/)(?:\w*Test|tests?|__tests__)\/|\.(?:test|spec)\.\w+$|Test\.\w+$/;
const SAYS_TWICE = /\btwice\b|\bbuilt again\b|\breus|duplicat|\bcop(?:y|ies|ied)\b|\bsecond (?:version|one|implementation)\b|\bsame (?:job|thing)\b|\balready (?:exists|there)\b/i;
const NEAR = 10;
const { findings: listed } = formSchema.properties;
const MARK = '♻️ ';

function nameIn(line) {
  return /^\+\+\+ b\/([^\t]+)/.exec(line)?.[1];
}

export function filesIn(diff) {
  return diff.split('\n').map(nameIn).filter(Boolean);
}

export function addedLines(diff) {
  let counts = false;
  let added = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) counts = !NOT_BUILT.test(nameIn(line) ?? '.md');
    else if (counts && /^\+.*\S/.test(line)) added++;
  }
  return added;
}

export function wrongTwice({ findings }, diff, wrongPlaces) {
  const changed = filesIn(diff);
  return [
    ...wrongPlaces(findings),
    ...wrongPlaces(findings.map(({ existing }) => existing), '.existing'),
    ...findings.flatMap(({ file, line, existing }, index) => [
      ...(changed.includes(file) ? [] : [`form.findings[${String(index)}].file: the change does not touch ${file}. Name the new one there, and the older one under existing`]),
      ...(file === existing.file && line === existing.line ? [`form.findings[${String(index)}].existing: this is the same place as the new one`] : []),
    ]),
  ];
}

function names(text, file) {
  return text.split(/[^\w.-]+/).some((word) => word.replace(/\.+$/, '') === basename(file));
}

function isTheSame(usual, { file, line, existing }) {
  const text = `${usual.title} ${usual.why} ${usual.fix}`;
  if (!SAYS_TWICE.test(text)) return false;
  if (file === existing.file) return usual.file === file && [line, existing.line].some((one) => Math.abs(one - usual.line) <= NEAR);
  return (usual.file === file && names(text, existing.file)) || (usual.file === existing.file && names(text, file));
}

function linesApart(usual, { file, line, existing }) {
  const there = [{ file, line }, existing].filter((place) => place.file === usual.file);
  return Math.min(...there.map((place) => Math.abs(place.line - usual.line)));
}

export function bothLooks(form, twice) {
  const levels = Object.keys(policy.levels);
  const only = [...twice.findings];
  const usual = form.findings.map((one) => {
    const [same] = only.filter((other) => isTheSame(one, other)).sort((a, b) => linesApart(one, a) - linesApart(one, b));
    if (!same) return one;
    only.splice(only.indexOf(same), 1);
    return { ...one, severity: levels[Math.min(levels.indexOf(one.severity), levels.indexOf(same.severity))] };
  });
  const told = only.map(({ existing, title, why, ...rest }) => ({ ...rest, title: `${MARK}${title}`, why: `${why} The other one: \`${existing.file}:${String(existing.line)}\`.` }));
  const findings = [...usual, ...told].sort((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity)).slice(0, listed.maxItems);
  return { ...form, findings };
}

export function withNote(form, note) {
  const summary = `${form.summary} ${MARK}${note}`;
  return [...summary].length <= formSchema.properties.summary.maxLength ? { ...form, summary } : form;
}
