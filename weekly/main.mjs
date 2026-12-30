#!/usr/bin/env node
import { tellTheWeek } from './week.mjs';

try {
  await tellTheWeek(process.argv.slice(2));
} catch (error) {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
}
