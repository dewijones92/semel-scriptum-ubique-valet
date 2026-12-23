#!/usr/bin/env node
import { run } from './review.mjs';

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(`❌ ${String(error.stderr ?? '').trim() || error.message}`);
  process.exitCode = 1;
}
