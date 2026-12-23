import { inflateRawSync } from 'node:zlib';
import { ARTIFACT, MB, TESTS, fileProblem, namesFor, reportOf, testsCalled } from '../lib/evidence.mjs';
import { policy } from '../lib/form.mjs';
import * as github from '../lib/github.mjs';
import { log } from './log.mjs';

const { maxArtifacts, maxFileMB, maxTotalMB } = policy.evidence;
const END = Buffer.from('504b0506', 'hex');
const END_BYTES = 22;
const ENTRY = 0x02014b50;
const DEFLATED = 8;
const MAX_TESTS = 20;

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
    if (tests.length > MAX_TESTS) log(`${String(tests.length)} tests are called "${claim.test}", so only the first ${String(MAX_TESTS)} are shown`);
    return tests.length > 0 ? { name: `${claim.id}.xml`, content: Buffer.from(reportOf(tests.slice(0, MAX_TESTS))) } : null;
  }
  for (const name of namesFor(claim)) {
    const content = fileIn(zip, name);
    const problem = content && fileProblem(name, content);
    if (problem) log(`left out ${problem}`);
    else if (content) return { name, content };
  }
  return null;
}

export function findProof(repo, sha, claims, { pages, download } = github) {
  const runs = pages(`repos/${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs').filter(
    (run) => run.head_sha === sha && run.repository?.full_name === repo && run.head_repository?.full_name === repo,
  );
  const artifacts = runs
    .filter((run) => run.status === 'completed' && ['success', 'failure'].includes(run.conclusion))
    .flatMap((run) => pages(`repos/${repo}/actions/runs/${String(run.id)}/artifacts`, 'artifacts').map((artifact) => ({ ...artifact, url: run.html_url })))
    .filter((artifact) => artifact.name.startsWith(ARTIFACT) && !artifact.expired)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
  log(`${String(runs.length)} run(s) of ${sha.slice(0, 7)}, with ${String(artifacts.length)} artifact(s) of evidence`);
  const found = new Map();
  for (const { id, name, size_in_bytes: size, url } of artifacts.slice(0, maxArtifacts)) {
    const wanted = claims.filter((claim) => !found.has(claim.id));
    if (wanted.length === 0) break;
    if (size > maxTotalMB * MB) {
      log(`left out ${name}: it is over ${String(maxTotalMB)} MB`);
      continue;
    }
    const zip = download(`repos/${repo}/actions/artifacts/${String(id)}/zip`);
    for (const claim of wanted)
      try {
        const file = proofIn(zip, claim);
        if (file) found.set(claim.id, { id: claim.id, ...file, artifact: id, url });
      } catch (error) {
        log(`could not read the proof of ${claim.id} in ${name}: ${error.message}`);
      }
  }
  return {
    files: claims.flatMap((claim) => found.get(claim.id) ?? []),
    missing: claims.filter((claim) => !found.has(claim.id)),
    runs: runs.length,
    running: runs.filter((run) => run.status !== 'completed').map((run) => ({ name: run.name, url: run.html_url })),
  };
}
