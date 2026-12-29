import { inflateRawSync } from 'node:zlib';
import { MB, TESTS, fileProblem, namesFor, partsOf, reportOf, testsCalled } from '../lib/evidence.mjs';
import { policy } from '../lib/form.mjs';
import * as github from '../lib/github.mjs';
import { log } from './log.mjs';

const { maxArtifacts, maxFileMB, maxTotalMB } = policy.evidence;
const END = Buffer.from('504b0506', 'hex');
const END_BYTES = 22;
const ENTRY = 0x02014b50;
const DEFLATED = 8;
const MAX_TESTS = 20;
const GATE = '.github/workflows/ai-review.yml';
const RED = ['failure', 'timed_out', 'cancelled', 'startup_failure', 'action_required'];

export function fileIn(zip, wanted) {
  const end = zip.lastIndexOf(END);
  if (end < 0 || end + END_BYTES > zip.length) throw new Error('it is not a zip');
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (zip.readUInt32LE(at) !== ENTRY) throw new Error('the zip is damaged');
    const name = zip.toString('utf8', at + 46, at + 46 + zip.readUInt16LE(at + 28));
    if (name === wanted) {
      const start = zip.readUInt32LE(at + 42);
      const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
      const packed = zip.subarray(data, data + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === DEFLATED ? inflateRawSync(packed, { maxOutputLength: maxFileMB * MB }) : packed;
    }
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return null;
}

function proofIn(zip, claim) {
  if (claim.test) {
    const tests = testsCalled(fileIn(zip, TESTS)?.toString('utf8') ?? '', claim.test);
    if (tests.length > MAX_TESTS) throw new Error(`${String(tests.length)} tests fit "${claim.test}", over the limit of ${String(MAX_TESTS)}. Use more of the name in the claim`);
    return tests.length > 0 ? { name: `${claim.id}.xml`, content: Buffer.from(reportOf(tests)) } : null;
  }
  for (const name of namesFor(claim)) {
    const content = fileIn(zip, name);
    const problem = content && fileProblem(name, content);
    if (problem) throw new Error(problem);
    if (content) return { name, content };
  }
  return null;
}

function newestOfEachJob(artifacts) {
  const replaces = (other, one) =>
    other.run.workflow_id === one.run.workflow_id && other.job === one.job && (other.run.id - one.run.id || other.attempt - one.attempt) > 0;
  return artifacts.filter((one) => !artifacts.some((other) => replaces(other, one)));
}

function runsOf(repo, sha, { pages }) {
  return pages(`repos/${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs').filter(
    (run) => run.head_sha === sha && run.repository?.full_name === repo && run.head_repository?.full_name === repo,
  );
}

const isGate = (run) => run.path.startsWith(GATE);
const isGoing = (run) => !['completed', 'waiting'].includes(run.status);
const isRed = (one) => RED.includes(one.conclusion);

function stillGoing(runs) {
  return runs.filter((run) => isGoing(run) && !isGate(run)).map((run) => ({ name: run.name, url: run.html_url }));
}

export function ciNow(repo, sha, from = github) {
  const runs = runsOf(repo, sha, from).filter((run) => !isGate(run));
  const replaces = (other, one) => other.workflow_id === one.workflow_id && other.event === one.event && other.id > one.id;
  const newest = runs.filter((one) => !runs.some((other) => replaces(other, one)));
  const mayHoldRed = newest.filter((run) => isRed(run) || run.status !== 'completed');
  const waiting = newest.filter((run) => run.status === 'waiting').map((run) => ({ name: run.name, url: run.html_url }));
  const redJobs = (run) => {
    const jobs = from.pages(`repos/${repo}/actions/runs/${String(run.id)}/jobs`, 'jobs').filter(isRed);
    return (jobs.length > 0 ? jobs : [run].filter(isRed)).map(({ name, conclusion, html_url: url }) => ({ name, workflow: run.name, conclusion, url }));
  };
  return { started: runs.length > 0, running: stillGoing(runs), waiting, red: () => mayHoldRed.flatMap(redJobs) };
}

export function findProof(repo, sha, claims, from = github) {
  const { pages, download } = from;
  const runs = runsOf(repo, sha, from);
  const made = runs
    .filter((run) => run.status === 'waiting' || (run.status === 'completed' && ['success', 'failure'].includes(run.conclusion)))
    .flatMap((run) => pages(`repos/${repo}/actions/runs/${String(run.id)}/artifacts`, 'artifacts').map((artifact) => ({ ...artifact, ...partsOf(artifact.name), run })))
    .filter((artifact) => artifact.job);
  const artifacts = newestOfEachJob(made);
  log(`${String(runs.length)} run(s) of ${sha.slice(0, 7)}, with ${String(made.length)} artifact(s) of evidence, of which these are the newest of their job: ${artifacts.map(({ id, name }) => `${name} (${String(id)})`).join(', ') || 'none'}`);
  const problems = artifacts.length > maxArtifacts ? [`CI made ${String(artifacts.length)} artifacts of evidence, over the limit of ${String(maxArtifacts)}`] : [];
  const files = [];
  for (const { id, name, job, run, expired, size_in_bytes: size } of artifacts.slice(0, maxArtifacts)) {
    if (expired || size > maxTotalMB * MB) {
      problems.push(`${name} ${expired ? 'has expired' : `is over ${String(maxTotalMB)} MB`}`);
      continue;
    }
    const zip = download(`repos/${repo}/actions/artifacts/${String(id)}/zip`);
    for (const claim of claims)
      try {
        const file = proofIn(zip, claim);
        if (file) files.push({ id: claim.id, ...file, job, workflow: run.name, path: `${job}-${String(id)}/${file.name}`, artifact: id, url: run.html_url });
      } catch (error) {
        problems.push(`${claim.id} in ${name}: ${error.message}`);
      }
  }
  return {
    files,
    replaced: made.filter((artifact) => !artifacts.includes(artifact)).map(({ id }) => id),
    missing: claims.filter((claim) => !files.some((file) => file.id === claim.id)),
    problems,
    runs: runs.length,
    running: stillGoing(runs),
  };
}
