import { readFileSync } from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export const policy = JSON.parse(readFileSync(new URL('../policy.json', import.meta.url), 'utf8'));

const VERSION = 4;
const MAX_FORM_BYTES = 1024 * 1024;
const MAX_CLAIMS_TEXT = 10_000;
export const HEADING = '## 🔍 Round ';
export const EVIDENCE_HEADING = '## 📸 Evidence: ';
export const WORDS_HEADING = '## 🎉 In plain words: ';

const text = (minLength, maxLength) => ({ type: 'string', minLength, maxLength });
const list = (items, maxItems) => ({ type: 'array', items, maxItems });
const object = (properties, optional = {}) => ({
  type: 'object',
  properties: { ...properties, ...optional },
  required: Object.keys(properties),
  additionalProperties: false,
});

export const formSchema = object({
  summary: text(10, 1000),
  findings: list(
    object({
      severity: { type: 'string', enum: Object.keys(policy.levels) },
      file: text(1, 300),
      line: { type: 'integer', minimum: 1 },
      title: text(5, 160),
      why: text(20, 1200),
      fix: text(5, 600),
    }),
    20,
  ),
  earlier: list(
    object({
      id: { type: 'string', pattern: '^r[0-9]+#[0-9]+$' },
      settled: { type: 'boolean' },
      why: text(5, 600),
    }),
    500,
  ),
});

export const evidenceSchema = object({
  claims: list(
    object({
      id: text(1, 60),
      proven: { type: 'boolean' },
      why: text(20, 600),
    }),
    policy.evidence.maxClaims,
  ),
});

const place = { file: text(1, 300), line: { type: 'integer', minimum: 1 } };
export const twiceSchema = object({
  findings: list(
    object({
      severity: { type: 'string', enum: ['major', 'minor'] },
      ...place,
      existing: object(place),
      title: text(5, 150),
      why: text(20, 800),
      fix: text(5, 600),
    }),
    policy.twice.maxFindings,
  ),
});

const wordsFields = {
  title: text(5, 100),
  what: text(20, 400),
  before: text(10, 400),
  now: text(10, 400),
  why: text(10, 400),
  when: text(10, 300),
  noticeable: { type: 'boolean' },
  steps: list(text(3, 200), 8),
  tryThis: text(0, 300),
};
const wordsClassification = {
  category: { type: 'string', enum: policy.words.categories },
  impact: { type: 'string', enum: policy.words.impacts },
};
export const wordsSchema = object({ ...wordsFields, ...wordsClassification });

export const weekSchema = object({
  best: list(object({ project: text(1, 100), what: text(10, 160), tryThis: text(5, 200) }), policy.week.maxBest),
  lines: list(object({ project: text(1, 100), text: text(10, 200) }), policy.week.maxLines),
  small: text(0, 250),
});

const commit = { type: 'string', pattern: '^[0-9a-f]{40}$' };
const made = {
  version: { type: 'integer', enum: [VERSION] },
  tool: commit,
  pr: { type: 'integer', minimum: 1 },
  commit,
  base: text(1, 255),
  claims: text(0, MAX_CLAIMS_TEXT),
  reviewer: object({
    family: { type: 'string', enum: Object.keys(policy.reviewers) },
    model: text(1, 100),
    effort: text(1, 20),
  }),
};

export const ONLY_CLAIMS = 'claims';
export const recordSchema = object({ ...made, round: { type: 'integer', minimum: 1 }, form: formSchema }, { only: { type: 'string', enum: [ONLY_CLAIMS] } });
const artifact = { type: 'integer', minimum: 1 };
export const judgementSchema = object(
  { ...made, artifacts: list(artifact, policy.evidence.maxArtifacts), form: evidenceSchema },
  { madeIn: list(object({ id: text(1, 60), artifact }), policy.evidence.maxArtifacts * policy.evidence.maxClaims) },
);

export const wordsRecordSchema = object({ ...made, form: object(wordsFields, wordsClassification) });

const KINDS = {
  review: { marker: '<!-- ai-review-form:', heading: HEADING, schema: recordSchema },
  evidence: { marker: '<!-- ai-evidence-form:', heading: EVIDENCE_HEADING, schema: judgementSchema },
  words: { marker: '<!-- ai-plain-words-form:', heading: WORDS_HEADING, schema: wordsRecordSchema },
};

function typeOf(value) {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return Number.isInteger(value) ? 'integer' : typeof value;
}

export function problems(value, schema, at = 'form') {
  if (typeOf(value) !== schema.type) return [`${at} is ${typeOf(value)}, not ${schema.type}`];
  const found = [];
  if (schema.enum && !schema.enum.includes(value)) found.push(`${at} is not one of ${schema.enum.join(', ')}`);
  if (schema.minimum !== undefined && value < schema.minimum) found.push(`${at} is under ${String(schema.minimum)}`);
  if (schema.type === 'string') {
    const length = [...value].length;
    if (schema.minLength !== undefined && value.trim().length < schema.minLength)
      found.push(`${at} is shorter than ${String(schema.minLength)}`);
    if (schema.maxLength !== undefined && length > schema.maxLength)
      found.push(`${at} has ${String(length)} characters, more than ${String(schema.maxLength)}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) found.push(`${at} does not match ${schema.pattern}`);
  }
  if (schema.type === 'array') {
    if (value.length > schema.maxItems) found.push(`${at} has more than ${String(schema.maxItems)} items`);
    value.forEach((item, index) => found.push(...problems(item, schema.items, `${at}[${String(index)}]`)));
  }
  if (schema.type === 'object') {
    for (const key of schema.required) if (!Object.hasOwn(value, key)) found.push(`${at}.${key} is missing`);
    for (const [key, item] of Object.entries(value))
      if (Object.hasOwn(schema.properties, key)) found.push(...problems(item, schema.properties[key], `${at}.${key}`));
      else found.push(`${at}.${key} is not part of the form`);
  }
  return found;
}

export function wordsEffort(family) {
  return policy.words.effort[family] ?? policy.reviewers[family].effort;
}

function filledIn({ number, head, base }, { family, tool }, claims, rest, kind) {
  const { model } = policy.reviewers[family];
  const effort = kind === 'words' ? wordsEffort(family) : policy.reviewers[family].effort;
  const record = { version: VERSION, tool, pr: number, commit: head.sha, base: base.ref, claims, reviewer: { family, model, effort }, ...rest };
  const wrong = problems(record, KINDS[kind].schema, kind);
  if (Buffer.byteLength(JSON.stringify(record)) > MAX_FORM_BYTES) wrong.push('the form is too long to read back');
  if (wrong.length > 0) throw new Error(wrong.join('; '));
  return record;
}

export function newRecord(pr, round, by, form, claims = '') {
  return filledIn(pr, by, claims, { round, form }, 'review');
}

export function newRecordOfClaims(pr, round, by, form, claims) {
  return filledIn(pr, by, claims, { round, only: ONLY_CLAIMS, form }, 'review');
}

export function newJudgement(pr, by, form, claims, files) {
  const madeIn = files.map(({ id, artifact }) => ({ id, artifact }));
  return filledIn(pr, by, claims, { artifacts: [...new Set(madeIn.map(({ artifact }) => artifact))], madeIn, form }, 'evidence');
}

export function newWords(pr, by, form, claims = '') {
  return filledIn(pr, by, claims, { form }, 'words');
}

export function encode(record, kind = 'review') {
  return `${KINDS[kind].marker}${deflateRawSync(JSON.stringify(record)).toString('base64')} -->`;
}

export function beginsAsForm(body, kind = 'review') {
  return (body ?? '').startsWith(KINDS[kind].heading);
}

export function holdsForm(body, kind = 'review') {
  return beginsAsForm(body, kind) || (body ?? '').includes(KINDS[kind].marker);
}

export function withoutMarkers(text) {
  return text.replaceAll('<!-- ai-', '<!--\u200b ai-');
}

export class OldForm extends Error {}

export function decode(body, kind = 'review') {
  const { marker, schema } = KINDS[kind];
  const packed = new RegExp(`${marker}([\\w+/=]+) -->\\s*$`).exec(body ?? '')?.[1];
  if (!packed) throw new Error('its form is damaged');
  const record = JSON.parse(
    inflateRawSync(Buffer.from(packed, 'base64'), { maxOutputLength: MAX_FORM_BYTES }).toString('utf8'),
  );
  if (Number.isInteger(record?.version) && record.version < VERSION) throw new OldForm(`its form has version ${String(record.version)}, not ${String(VERSION)}`);
  const wrong = problems(record, schema, kind);
  if (wrong.length > 0) throw new Error(wrong[0]);
  return record;
}
