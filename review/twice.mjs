import { basename, extname } from 'node:path';
import { formSchema, policy } from '../lib/form.mjs';

const NOT_BUILT = /\.(?:md|txt|json|ya?ml|toml|properties|svg|xml|lock)$|(?:^|\/)(?:\w*Test|tests?|__tests__)\/|\.(?:test|spec)\.\w+$|Test\.\w+$/;
const SAYS_TWICE = /\btwice\b|\bagain\b|\balready\b|\bsecond\b|\breus|\bsame\b|\bshare|duplicat|\bcop(?:y|ies|ied)\b/i;
const NEAR = 10;
const { findings: listed } = formSchema.properties;
const MARK = '♻️ ';

export function filesIn(diff) {
  return [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(([, file]) => file);
}

export function addedLines(diff) {
  let counts = false;
  let added = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) counts = !NOT_BUILT.test(line);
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

const nameOf = (file) => basename(file, extname(file));

function isTheSame(usual, { file, line, existing }) {
  const text = `${usual.title} ${usual.why} ${usual.fix}`;
  if (!SAYS_TWICE.test(text)) return false;
  if (file === existing.file) return usual.file === file && [line, existing.line].some((one) => Math.abs(one - usual.line) <= NEAR);
  return (usual.file === file && text.includes(nameOf(existing.file))) || (usual.file === existing.file && text.includes(nameOf(file)));
}

export function bothLooks(form, twice) {
  const only = twice.findings.filter((one) => !form.findings.some((usual) => isTheSame(usual, one)));
  const told = only.map(({ existing, title, why, ...rest }) => ({ ...rest, title: `${MARK}${title}`, why: `${why} The other one: \`${existing.file}:${String(existing.line)}\`.` }));
  const levels = Object.keys(policy.levels);
  const findings = [...form.findings, ...told].sort((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity)).slice(0, listed.maxItems);
  return { ...form, findings };
}

export function withNote(form, note) {
  const summary = `${form.summary} ${MARK}${note}`;
  return [...summary].length <= formSchema.properties.summary.maxLength ? { ...form, summary } : form;
}
