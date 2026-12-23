import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { policy } from '../../lib/form.mjs';
import { fileIn, findProof } from '../proof.mjs';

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
  return { id, name: 'CI', head_sha: HEAD, status: 'completed', conclusion: 'success', html_url: `https://example.test/runs/${String(id)}`, repository: home, head_repository: home, ...over };
}

function github(runs) {
  const asked = [];
  const artifacts = runs.flatMap(({ files, artifact = {}, ...one }) => (files ? [{ id: one.id * 10, name: 'evidence-test-1', size_in_bytes: 100, expired: false, created_at: `2026-12-23T10:0${String(one.id)}:00Z`, run: one.id, files, ...artifact }] : []));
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
      expect(files).toEqual([{ id: 'badge-shows', name: 'badge-shows.png', content: PNG, artifact: 10, url: 'https://example.test/runs/1' }]);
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
    for (const artifact of [{ name: 'reports' }, { expired: true }, { size_in_bytes: policy.evidence.maxTotalMB * 1024 * 1024 + 1 }]) {
      const from = github([run(1, { files, artifact })]);
      expect(findProof(REPO, HEAD, [badge], from).missing).toEqual([badge]);
      expect(from.asked.some((path) => path.endsWith('/zip'))).toBe(false);
    }
  });

  it('is the newest one, and may be spread over several runs', () => {
    const newer = Buffer.concat([PNG, Buffer.from('2')]);
    const { files, missing } = proof(
      [run(1, { files: [['badge-shows.png', PNG], ['tests.xml', TESTS]] }), run(2, { files: [['badge-shows.png', newer]] })],
      [badge, locked],
    );
    expect(missing).toEqual([]);
    expect(files.map((file) => [file.name, file.artifact])).toEqual([['badge-shows.png', 20], ['stays-locked.xml', 10]]);
    expect(files[0].content).toEqual(newer);
  });

  it('of a test is its own result, out of every report of the job', () => {
    expect(proof([run(1, { files: [['tests.xml', TESTS]] })], [locked]).files[0].content.toString()).toBe(`<testsuite>\n${CASE}\n</testsuite>\n`);
    const elsewhere = [['stays-locked.xml', TESTS], ['reports/tests.xml', TESTS], ['tests.xml', Buffer.from('<testsuite><testcase name="other"/></testsuite>')]];
    for (const file of elsewhere) expect(proof([run(1, { files: [file] })], [locked]).missing).toEqual([locked]);
  });

  it('is not taken from a run that is still going, which is named', () => {
    const result = proof([run(1, { status: 'in_progress', conclusion: null, files: [['badge-shows.png', PNG]] })]);
    expect(result).toMatchObject({ files: [], missing: [badge], runs: 1, running: [{ name: 'CI', url: 'https://example.test/runs/1' }] });
  });

  it('is never a file with a hostile name, a wrong type or broken content', () => {
    for (const name of ['../badge-shows.png', '/badge-shows.png', 'x/badge-shows.png', 'x\\badge-shows.png', 'badge-shows.png/', 'badge-shows.png\u0000.sh', 'badge-shows.xml', 'badge-shows.svg'])
      expect(proof([run(1, { files: [[name, PNG]] })]).files, name).toEqual([]);
    expect(proof([run(1, { files: [['badge-shows.png', Buffer.from('<html>')]] })]).missing).toEqual([badge]);
    expect(proof([run(1, { files: Buffer.from('not a zip') })]).missing).toEqual([badge]);
  });

  it('stops at a limited number of downloads', () => {
    const many = Array.from({ length: policy.evidence.maxArtifacts + 5 }, (_, index) => run(index + 1, { files: [['other.png', PNG]] }));
    const from = github(many);
    findProof(REPO, HEAD, [badge], from);
    expect(from.asked.filter((path) => path.endsWith('/zip'))).toHaveLength(policy.evidence.maxArtifacts);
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
