import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACT, MB, fileProblem } from '../lib/evidence.mjs';
import { policy } from '../lib/form.mjs';

const { env } = process;
const { keepDays, maxFiles, maxTotalMB } = policy.evidence;
const folder = env['EVIDENCE_FOLDER'];
const entries = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [];
let total = 0;

const problems = entries.slice(0, maxFiles).flatMap((entry) => {
  if (!entry.isFile()) return [`${entry.name} is not a plain file. Put the files straight into ${folder}`];
  const content = readFileSync(join(folder, entry.name));
  total += content.length;
  return fileProblem(entry.name, content) ?? [];
});
if (entries.length > maxFiles) problems.push(`${String(entries.length)} files are too many: ${folder} may hold ${String(maxFiles)}`);
if (total > maxTotalMB * MB) problems.push(`the files are ${(total / MB).toFixed(2)} MB together, over the ${String(maxTotalMB)} MB limit`);

console.info(`dewidebug evidence: ${String(entries.length)} file(s) in ${folder}: ${entries.map((entry) => entry.name).join(', ') || 'nothing to upload'}`);
for (const problem of problems) console.error(`::error::👎 ${problem}`);
if (problems.length > 0) process.exitCode = 1;
else if (entries.length > 0) appendFileSync(env['GITHUB_OUTPUT'], `name=${ARTIFACT}${env['GITHUB_JOB']}-${randomBytes(4).toString('hex')}\ndays=${String(keepDays)}\n`);
