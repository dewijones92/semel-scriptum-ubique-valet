import { existsSync, readdirSync, statSync } from 'node:fs';
import { posix } from 'node:path';

const SKIPPED = ['node_modules', '.git'];

function filesIn(place) {
  if (!existsSync(place)) return [];
  if (statSync(place).isFile()) return [place];
  return readdirSync(place, { withFileTypes: true }).flatMap((entry) => {
    const path = posix.join(place, entry.name);
    if (entry.isDirectory()) return SKIPPED.includes(entry.name) ? [] : filesIn(path);
    return entry.isFile() ? [path] : [];
  });
}

export function filesFitting(pattern) {
  const parts = posix.normalize(pattern).replace(/\/$/, '').replace(/^\.$/, '**').split('/');
  const wild = parts.findIndex((part) => part.includes('*'));
  const start = wild < 0 ? parts.join('/') : parts.slice(0, wild).join('/') || (wild > 0 ? '/' : '.');
  const fits = parts.map((part, index) => {
    const last = index === parts.length - 1;
    if (part === '**') return last ? '.*' : '(?:[^/]+/)*';
    return `${part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '[^/]*')}${last ? '' : '/'}`;
  });
  const whole = new RegExp(`^${fits.join('')}(?:/.*)?$`);
  return filesIn(start).filter((path) => whole.test(path));
}
