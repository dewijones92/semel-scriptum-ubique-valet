import { posix } from 'node:path';

const TYPES = ['feat', 'fix', 'docs', 'test', 'chore', 'refactor', 'style', 'ci', 'perf', 'build', 'revert'];
const TITLE = new RegExp(`^(${TYPES.join('|')})(\\([a-z0-9._/-]+\\))?!?: \\S.{2,}$`, 'u');
const GITHUB_REVERT = /^Revert ".*\S.*"$/;
const MIN_DESCRIPTION = 40;
const MB = 1024 * 1024;
const MAX_MB = 5;
const FORBIDDEN = [
  /\.(keystore|jks|p12|pfx|pem|key)$/i,
  /^(keystore|local)\.properties$/i,
  /^google-services\.json$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/i,
  /^\.env(\..+)?$/i,
];
const ALLOWED = ['.env.example'];

export function titleProblems(title) {
  const text = title.trim();
  if (TITLE.test(text) || GITHUB_REVERT.test(text)) return [];
  return [
    `the title "${text}" is not a Conventional Commit. Write "<type>(<optional scope>): <summary>", with a type from ${TYPES.join(', ')}`,
  ];
}

function normalised(line) {
  return line.trim().replace(/\[[xX]\]/g, '[ ]');
}

function withoutComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

export function writtenText(body, template) {
  const own = new Set(withoutComments(template).split('\n').map(normalised).filter(Boolean));
  return withoutComments(body)
    .split('\n')
    .map(normalised)
    .filter((line) => line && !line.startsWith('#') && !/^[-*]\s*(\[ \])?\s*$/.test(line) && !own.has(line))
    .join(' ');
}

export function descriptionProblems(body, template) {
  const { length } = writtenText(body, template);
  if (length >= MIN_DESCRIPTION) return [];
  return [
    `the description has ${String(length)} characters beyond the template. Write at least ${String(MIN_DESCRIPTION)} on what changed and why`,
  ];
}

export function sizeProblems(sizes, bigOnPurpose = {}) {
  return Object.entries(sizes).flatMap(([path, size]) => {
    const limit = bigOnPurpose[path] ?? MAX_MB;
    return size > limit * MB
      ? [`${path} is ${(size / MB).toFixed(2)} MB, over the ${String(limit)} MB limit for a tracked file`]
      : [];
  });
}

export function secretProblems(paths) {
  return paths.flatMap((path) => {
    const name = posix.basename(path);
    return !ALLOWED.includes(name) && FORBIDDEN.some((pattern) => pattern.test(name))
      ? [`${path} looks like a secret or a local settings file, which must not be tracked`]
      : [];
  });
}

function decoded(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function linkProblems(path, text, exists) {
  const prose = text.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1/gm, '').replace(/`[^`\n]+`/g, '');
  return [...prose.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)].flatMap((match) => {
    const raw = match[1].trim();
    const target = raw.startsWith('<') ? raw.slice(1).split('>')[0] : raw.split(/\s/)[0];
    if (!target || /^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) return [];
    const file = decoded(target.split(/[#?]/)[0]);
    if (!file) return [];
    const resolved = file.startsWith('/') ? file.slice(1) : posix.normalize(posix.join(posix.dirname(path), file));
    return exists(resolved) ? [] : [`${path} links to "${raw}", but ${resolved} does not exist`];
  });
}
