#!/usr/bin/env node
import { stopReviewers } from '../review/reviewers.mjs';
import { runExam } from './exam.mjs';

process.once('SIGINT', () => {
  stopReviewers();
  process.exit(130);
});

try {
  await runExam(process.argv.slice(2));
} catch (error) {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
}
