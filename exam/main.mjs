#!/usr/bin/env node
import { runExam } from './exam.mjs';

try {
  await runExam(process.argv.slice(2));
} catch (error) {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
}
