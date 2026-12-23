import { readFileSync } from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export const policy = JSON.parse(readFileSync(new URL('../policy.json', import.meta.url), 'utf8'));

const VERSION = 3;
const MARKER = /<!-- ai-review-form:([\w+/=]+) -->\s*$/;
const MAX_FORM_BYTES = 1024 * 1024;
export const HEADING = '## 🔍 Round ';

const text = (minLength, maxLength) => ({ type: 'string', minLength, maxLength });
const list = (items, maxItems) => ({ type: 'array', items, maxItems });
const object = (properties) => ({
  type: 'object',
  properties,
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

export const recordSchema = object({
  version: { type: 'integer', enum: [VERSION] },
  pr: { type: 'integer', minimum: 1 },
  round: { type: 'integer', minimum: 1 },
  commit: { type: 'string', pattern: '^[0-9a-f]{40}$' },
  base: text(1, 255),
  reviewer: object({
    family: { type: 'string', enum: Object.keys(policy.reviewers) },
    model: text(1, 100),
    effort: text(1, 20),
  }),
  form: formSchema,
});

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

export function newRecord({ number, head, base }, round, family, form) {
  const { model, effort } = policy.reviewers[family];
  const record = { version: VERSION, pr: number, round, commit: head.sha, base: base.ref, reviewer: { family, model, effort }, form };
  const wrong = problems(record, recordSchema, 'review');
  if (Buffer.byteLength(JSON.stringify(record)) > MAX_FORM_BYTES) wrong.push('the form is too long to read back');
  if (wrong.length > 0) throw new Error(wrong.join('; '));
  return record;
}

export function encode(record) {
  return `<!-- ai-review-form:${deflateRawSync(JSON.stringify(record)).toString('base64')} -->`;
}

export function holdsForm(body) {
  const said = body ?? '';
  return said.startsWith(HEADING) || said.includes('<!-- ai-review-form:');
}

export class OldForm extends Error {}

export function decode(body) {
  const packed = MARKER.exec(body ?? '')?.[1];
  if (!packed) throw new Error('its form is damaged');
  const record = JSON.parse(
    inflateRawSync(Buffer.from(packed, 'base64'), { maxOutputLength: MAX_FORM_BYTES }).toString('utf8'),
  );
  if (Number.isInteger(record?.version) && record.version < VERSION) throw new OldForm(`its form has version ${String(record.version)}, not ${String(VERSION)}`);
  const wrong = problems(record, recordSchema, 'review');
  if (wrong.length > 0) throw new Error(wrong[0]);
  return record;
}
