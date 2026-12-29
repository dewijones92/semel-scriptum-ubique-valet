import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { policy } from '../../lib/form.mjs';
import { ciNow, fileIn, findProof } from '../proof.mjs';

const REPO = 'owner/repo';
const HEAD = 'a'.repeat(40);
const PNG = Buffer.from('89504e470d0a1a0a0001', 'hex');
const badge = { id: 'badge-shows', kind: 'screenshot', text: 'The lock badge shows' };
const locked = { id: 'stays-locked', kind: 'test', test: 'swiping while locked', text: 'Swiping does nothing' };
const CASE = '<testcase classname="LockTest" name="swiping while locked"/>';
const TESTS = Buffer.from(`<testsuite><testcase classname="LockTest" name="other"/>${CASE}</testsuite>`);

function zip(files, { claimedSize } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of files) {
    const packed = deflateRawSync(content);
    const title = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(title.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(claimedSize ?? content.length, 24);
    central.writeUInt16LE(title.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, title, packed);
    centrals.push(central, title);
    offset += local.length + title.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(centrals).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

function run(id, over = {}) {
  const home = { full_name: REPO };
  return { id, name: 'CI', workflow_id: 1, path: '.github/workflows/ci.yml', head_sha: HEAD, status: 'completed', conclusion: 'success', html_url: `https://example.test/runs/${String(id)}`, repository: home, head_repository: home, ...over };
}

const named = (job, { leg = 0, attempt = 1 } = {}) => `evidence-${job}-${String(leg)}-${String(attempt)}-0a1b2c3d`;

function github(runs, more = []) {
  const asked = [];
  const artifacts = more.concat(runs.flatMap(({ files, artifact = {}, ...one }) => (files ? [{ id: one.id * 10, name: named('test'), size_in_bytes: 100, expired: false, created_at: `2026-12-23T10:0${String(one.id)}:00Z`, run: one.id, files, ...artifact }] : [])));
  return {
    asked,
    pages: (path) => {
      asked.push(path);
      const id = /runs\/(\d+)\/artifacts$/.exec(path)?.[1];
      return id ? artifacts.filter((artifact) => artifact.run === Number(id)) : runs;
    },
    download: (path) => {
      asked.push(path);
      const found = artifacts.find((artifact) => path.endsWith(`/${String(artifact.id)}/zip`)).files;
      return Buffer.isBuffer(found) ? found : zip(found);
    },
  };
}

const proof = (runs, claims = [badge]) => findProof(REPO, HEAD, claims, github(runs));

describe('the proof', () => {
  it('is the file named after the claim, from a run that is over, passed or failed', () => {
    for (const conclusion of ['success', 'failure']) {
      const { files, missing } = proof([run(1, { conclusion, files: [['other.png', PNG], ['badge-shows.png', PNG]] })]);
      expect(missing).toEqual([]);
      expect(files).toEqual([{ id: 'badge-shows', name: 'badge-shows.png', job: 'test-0', workflow: 'CI', path: 'test-0-10/badge-shows.png', content: PNG, artifact: 10, url: 'https://example.test/runs/1' }]);
    }
  });

  it('comes from this commit of this repository, never from a fork', () => {
    const files = [['badge-shows.png', PNG]];
    const fork = { full_name: 'someone/repo' };
    for (const over of [{ head_repository: fork }, { repository: fork }, { head_repository: null }, { head_sha: 'b'.repeat(40) }, { conclusion: 'cancelled' }]) {
      const from = github([run(1, { ...over, files })]);
      expect(findProof(REPO, HEAD, [badge], from).missing).toEqual([badge]);
      expect(from.asked).toHaveLength(1);
    }
  });

  it('is only looked for in evidence that is still there and not too big', () => {
    const files = [['badge-shows.png', PNG]];
    for (const artifact of [{ name: 'reports' }, { name: 'evidence-../../x-0-1-0a1b2c3d' }, { expired: true }, { size_in_bytes: policy.evidence.maxTotalMB * 1024 * 1024 + 1 }]) {
      const from = github([run(1, { files, artifact })]);
      expect(findProof(REPO, HEAD, [badge], from).missing).toEqual([badge]);
      expect(from.asked.some((path) => path.endsWith('/zip'))).toBe(false);
    }
  });

  it('may be spread over several workflows, and is the newest of each job', () => {
    const newer = Buffer.concat([PNG, Buffer.from('2')]);
    const { files, missing } = proof(
      [run(1, { files: [['badge-shows.png', PNG]] }), run(2, { files: [['badge-shows.png', newer]] }), run(3, { workflow_id: 2, files: [['tests.xml', TESTS]] })],
      [badge, locked],
    );
    expect(missing).toEqual([]);
    expect(files.map((file) => [file.name, file.artifact])).toEqual([['badge-shows.png', 20], ['stays-locked.xml', 30]]);
    expect(files[0].content).toEqual(newer);
  });

  describe('of one test that ran in several jobs', () => {
    const FAILED = '<testcase classname="LockTest" name="swiping while locked"><failure message="it moved"/></testcase>';
    const results = (test) => [['tests.xml', Buffer.from(`<testsuite>${test}</testsuite>`)]];
    const made = (id, name, files, over = {}) => ({ id, name, files, run: 1, size_in_bytes: 100, expired: false, created_at: `2026-12-23T11:0${String(id % 10)}:00Z`, ...over });
    const outcomes = (artifacts, runs = [run(1)]) => {
      const { files, missing, problems } = findProof(REPO, HEAD, [locked], github(runs, artifacts));
      expect({ missing, problems }).toEqual({ missing: [], problems: [] });
      return files.map((file) => [file.job, file.artifact, file.content.toString().includes('<failure') ? 'failed' : 'passed']).sort();
    };

    it('holds what every job says, so a pass never hides a failure', () => {
      const unit = made(11, named('unit'), results(FAILED));
      const device = made(12, named('device-tests'), results(CASE));
      const both = [['device-tests-0', 12, 'passed'], ['unit-0', 11, 'failed']];
      expect(outcomes([unit, device])).toEqual(both);
      expect(outcomes([device, { ...unit, created_at: '2026-12-23T12:00:00Z' }])).toEqual(both);
    });

    it('holds every leg of a matrix, and all that one job uploaded', () => {
      expect(outcomes([made(11, named('unit', { leg: 0 }), results(FAILED)), made(12, named('unit', { leg: 1 }), results(CASE))])).toEqual([['unit-0', 11, 'failed'], ['unit-1', 12, 'passed']]);
      expect(outcomes([made(11, named('unit'), results(FAILED)), made(12, named('unit'), results(CASE))])).toEqual([['unit-0', 11, 'failed'], ['unit-0', 12, 'passed']]);
    });

    it('holds only the newest attempt of a job that ran again, beside the jobs that did not', () => {
      const first = made(11, named('unit'), results(FAILED));
      const again = made(13, named('unit', { attempt: 2 }), results(CASE));
      const device = made(12, named('device-tests'), results(CASE));
      expect(outcomes([first, again, device])).toEqual([['device-tests-0', 12, 'passed'], ['unit-0', 13, 'passed']]);
      expect(outcomes([made(11, named('unit', { attempt: 9 }), results(CASE)), made(13, named('unit', { attempt: 10 }), results(FAILED))])).toEqual([['unit-0', 13, 'failed']]);
    });

    it('holds only the newest run of a workflow, but every workflow', () => {
      const runs = [run(1), run(2), run(3, { workflow_id: 2 })];
      const artifacts = [made(11, named('unit', { attempt: 2 }), results(FAILED)), made(12, named('unit'), results(CASE), { run: 2 }), made(13, named('unit'), results(FAILED), { run: 3 })];
      expect(outcomes(artifacts, runs)).toEqual([['unit-0', 12, 'passed'], ['unit-0', 13, 'failed']]);
    });

    it('gives each file a place of its own', () => {
      const { files } = findProof(REPO, HEAD, [locked], github([run(1)], [made(11, named('unit'), results(FAILED)), made(12, named('unit'), results(CASE))]));
      expect(files.map((file) => file.path).sort()).toEqual(['unit-0-11/stays-locked.xml', 'unit-0-12/stays-locked.xml']);
    });

    it('says so when something could hide a result', () => {
      const good = made(11, named('unit'), results(CASE));
      const problem = (over, test = CASE) => findProof(REPO, HEAD, [locked], github([run(1)], [good, made(12, named('device-tests'), results(test), over)])).problems;
      expect(problem({})).toEqual([]);
      expect(problem({ expired: true })).toEqual([expect.stringContaining('expired')]);
      expect(problem({ size_in_bytes: policy.evidence.maxTotalMB * 1024 * 1024 + 1 })).toEqual([expect.stringContaining('MB')]);
      expect(problem({ files: Buffer.from('not a zip') })).toEqual([expect.stringContaining('not a zip')]);
      expect(problem({}, CASE.repeat(21))).toEqual([expect.stringContaining('21 tests')]);
    });
  });

  it('of a test is its own result, out of every report of the job', () => {
    expect(proof([run(1, { files: [['tests.xml', TESTS]] })], [locked]).files[0].content.toString()).toBe(`<testsuite>\n${CASE}\n</testsuite>\n`);
    const elsewhere = [['stays-locked.xml', TESTS], ['reports/tests.xml', TESTS], ['tests.xml', Buffer.from('<testsuite><testcase name="other"/></testsuite>')]];
    for (const file of elsewhere) expect(proof([run(1, { files: [file] })], [locked]).missing).toEqual([locked]);
  });

  it('is not taken from a run that is still going, which is named', () => {
    const result = proof([run(1, { status: 'in_progress', conclusion: null, files: [['badge-shows.png', PNG]] })]);
    expect(result).toMatchObject({ files: [], missing: [badge], runs: 1, running: [{ name: 'CI', url: 'https://example.test/runs/1' }] });
    for (const over of [{ status: 'waiting' }, { status: 'in_progress', path: '.github/workflows/ai-review.yml' }]) expect(proof([run(1, over)]).running).toEqual([]);
  });

  it('is also taken from a run that waits for an approval, so that a failure in it is not hidden', () => {
    const failed = CASE.replace('/>', '><failure/></testcase>');
    const waits = run(1, { status: 'waiting', conclusion: null, files: [['tests.xml', Buffer.from(`<testsuite>${failed}</testsuite>`)]] });
    const { files } = proof([waits, run(2, { workflow_id: 2, files: [['tests.xml', TESTS]] })], [locked]);
    expect(files.map(({ content }) => content.toString().includes('<failure/>')).sort()).toEqual([false, true]);
  });

  it('is never a file with a hostile name, a wrong type or broken content', () => {
    for (const name of ['../badge-shows.png', '/badge-shows.png', 'x/badge-shows.png', 'x\\badge-shows.png', 'badge-shows.png/', 'badge-shows.png\u0000.sh', 'badge-shows.xml', 'badge-shows.svg'])
      expect(proof([run(1, { files: [[name, PNG]] })]).files, name).toEqual([]);
    expect(proof([run(1, { files: [['badge-shows.png', Buffer.from('<html>')]] })]).missing).toEqual([badge]);
    expect(proof([run(1, { files: Buffer.from('not a zip') })]).missing).toEqual([badge]);
  });

  it('stops at a limited number of downloads, and says that there was more', () => {
    const many = Array.from({ length: policy.evidence.maxArtifacts + 5 }, (_, index) => run(index + 1, { workflow_id: index, files: [['other.png', PNG]] }));
    const from = github(many);
    expect(findProof(REPO, HEAD, [badge], from).problems).toEqual([expect.stringContaining('25')]);
    expect(from.asked.filter((path) => path.endsWith('/zip'))).toHaveLength(policy.evidence.maxArtifacts);
  });
});

describe('what CI is doing', () => {
  const seen = (runs, jobs = []) => ciNow(REPO, HEAD, { pages: (path) => (path.endsWith('/jobs') ? jobs : runs) });

  it('has not started while there is no run beside the gate', () => {
    const gate = run(1, { path: '.github/workflows/ai-review.yml' });
    expect(seen([])).toMatchObject({ started: false, running: [] });
    expect(seen([gate])).toMatchObject({ started: false });
    expect(seen([gate, run(2, { status: 'queued', conclusion: null })])).toMatchObject({ started: true, running: [{ name: 'CI' }] });
  });

  it('names each job that ended red, in the newest run of its workflow', () => {
    const jobs = [{ name: 'unit', conclusion: 'failure', html_url: 'https://example.test/job' }, { name: 'lint', conclusion: 'success' }];
    expect(seen([run(1, { conclusion: 'failure' })], jobs).red()).toEqual([{ name: 'unit', workflow: 'CI', conclusion: 'failure', url: 'https://example.test/job' }]);
    expect(seen([run(1, { conclusion: 'cancelled' })]).red()).toEqual([{ name: 'CI', workflow: 'CI', conclusion: 'cancelled', url: 'https://example.test/runs/1' }]);
    expect(seen([run(1, { conclusion: 'failure' }), run(2)], jobs).red()).toEqual([]);
    expect(seen([run(1, { status: 'in_progress', conclusion: null })], jobs).red()).toMatchObject([{ name: 'unit' }]);
    expect(seen([run(1, { status: 'in_progress', conclusion: null })]).red()).toEqual([]);
    expect(seen([run(1, { conclusion: 'failure', event: 'push' }), run(2, { event: 'pull_request' })], jobs).red()).toHaveLength(1);
  });
});

describe('a run that waits for an approval', () => {
  it('is named, and does not count as still going', () => {
    const pages = (runs) => ({ pages: () => runs });
    const waiting = run(1, { status: 'waiting', conclusion: null });
    expect(ciNow(REPO, HEAD, pages([waiting]))).toMatchObject({ started: true, running: [], waiting: [{ name: 'CI', url: 'https://example.test/runs/1' }] });
    expect(ciNow(REPO, HEAD, pages([waiting, run(2)])).waiting).toEqual([]);
  });

  it('still tells which of its jobs ended red', () => {
    const jobs = [{ name: 'unit', conclusion: 'failure', html_url: 'https://example.test/job' }, { name: 'deploy', conclusion: null }];
    const pages = (path) => (path.endsWith('/jobs') ? jobs : [run(1, { status: 'waiting', conclusion: null })]);
    expect(ciNow(REPO, HEAD, { pages }).red()).toMatchObject([{ name: 'unit' }]);
  });
});

describe('a zip', () => {
  it('gives back one file, and nothing when it is not there', () => {
    const packed = zip([['a.txt', Buffer.from('one')], ['b.txt', Buffer.from('two')]]);
    expect(fileIn(packed, 'b.txt').toString()).toBe('two');
    expect(fileIn(packed, 'c.txt')).toBe(null);
  });

  it('cannot unpack into more than one file may hold, whatever size it says it has', () => {
    const bomb = [['a.txt', Buffer.alloc(policy.evidence.maxFileMB * 1024 * 1024 + 1)]];
    expect(() => fileIn(zip(bomb), 'a.txt')).toThrow();
    expect(() => fileIn(zip(bomb, { claimedSize: 3 }), 'a.txt')).toThrow();
  });
});
