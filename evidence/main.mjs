import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARTIFACT, MB, TESTS, fileProblem, reportOf, testsIn } from '../lib/evidence.mjs';
import { policy } from '../lib/form.mjs';

const { env } = process;
const { keepDays, maxFiles, maxFileMB, maxTotalMB } = policy.evidence;
const folder = env['EVIDENCE_FOLDER'];
const entries = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [];
const upload = mkdtempSync(join(env['RUNNER_TEMP'] || tmpdir(), 'evidence-'));
const tests = [];
const kept = [];
let total = 0;

function log(message) {
  console.info(`dewidebug evidence: ${message}`);
}

function keep(name, content) {
  total += content.length;
  kept.push(name);
  writeFileSync(join(upload, name), content);
}

const problems = entries.slice(0, maxFiles).flatMap((entry) => {
  if (!entry.isFile()) return [`${entry.name} is not a plain file. Put the files straight into ${folder}`];
  const content = readFileSync(join(folder, entry.name));
  if (entry.name.endsWith('.xml')) {
    const found = testsIn(content.toString('utf8'));
    tests.push(...found);
    return found.length > 0 ? [] : [`${entry.name} is not a JUnit report with a test in it`];
  }
  const problem = fileProblem(entry.name, content);
  if (!problem) keep(entry.name, content);
  return problem ?? [];
});
if (entries.length > maxFiles) problems.push(`${String(entries.length)} files are too many: ${folder} may hold ${String(maxFiles)}`);

for (const place of (env['EVIDENCE_REPORTS'] ?? '').split(/\s+/).filter(Boolean)) {
  if (!existsSync(place)) {
    log(`there is no ${place}, so it adds no test results`);
    continue;
  }
  const reports = readdirSync(place, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.xml'));
  for (const { parentPath, name } of reports) tests.push(...testsIn(readFileSync(join(parentPath, name), 'utf8')));
}
if (tests.length > 0) {
  const results = Buffer.from(reportOf(tests));
  if (results.length > maxFileMB * MB)
    problems.push(`the test results are ${(results.length / MB).toFixed(2)} MB, over the ${String(maxFileMB)} MB limit. Name fewer folders under reports`);
  keep(TESTS, results);
}
if (total > maxTotalMB * MB) problems.push(`the files are ${(total / MB).toFixed(2)} MB together, over the ${String(maxTotalMB)} MB limit`);

log(`${String(tests.length)} test result(s), and from ${folder}: ${kept.join(', ') || 'nothing to upload'}`);
for (const problem of problems) console.error(`::error::👎 ${problem}`);
if (problems.length > 0) process.exitCode = 1;
else if (kept.length > 0)
  appendFileSync(env['GITHUB_OUTPUT'], `name=${ARTIFACT}${env['GITHUB_JOB']}-${randomBytes(4).toString('hex')}\ndays=${String(keepDays)}\nfolder=${upload}\n`);
