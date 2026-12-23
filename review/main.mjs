#!/usr/bin/env node
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HERE, newestTool } from './newest.mjs';

const LOCAL = '--local';

try {
  const args = process.argv.slice(2);
  const { folder, commit } = args.includes(LOCAL) ? { folder: HERE, commit: null } : newestTool();
  const { run } = await import(pathToFileURL(join(folder, 'review/review.mjs')));
  await run(args.filter((arg) => arg !== LOCAL), commit);
} catch (error) {
  console.error(`❌ ${String(error.stderr ?? '').trim() || error.message}`);
  process.exitCode = 1;
}
