import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encode, newWords, policy } from '../../lib/form.mjs';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { wordsBody } from '../../review/words.mjs';
import { tellTheWeek } from '../week.mjs';

vi.hoisted(() => {
  process.env.GH_RETRY_MS = '0';
});

const NOW = new Date('2026-12-30T12:00:00Z');
const USES = `uses: ${policy.tool.repo}/.github/workflows/ai-review.yml@main`;
const HEAD = 'a'.repeat(40);
const restoreEnvironment = rememberEnvironment();

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const input = readFileSync(0, 'utf8');
appendFileSync(process.env.FAKE_CALLS, JSON.stringify({ args, input }) + '\\n');
const { query, variables } = JSON.parse(input);
const world = JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8'));
const at = Number(variables.after ?? 0);
const page = (all, size) => ({ pageInfo: { hasNextPage: at + size < all.length, endCursor: String(at + size) }, nodes: all.slice(at, at + size) });
const shared = Object.entries(world.repos).map(([nameWithOwner, text]) => ({ nameWithOwner, file0: { text } }));
console.log(JSON.stringify({ data: query.includes('search(') ? { search: page(world.merged, 2) } : { repositoryOwner: { repositories: page(shared, 100) } } }));
`;

const FAKE_CLAUDE = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
appendFileSync(process.env.FAKE_ASKED, JSON.stringify({ args: process.argv.slice(2), prompt: readFileSync(0, 'utf8') }) + '\\n');
const answer = JSON.parse(process.env.FAKE_ANSWER);
console.log(JSON.stringify(answer ? { is_error: false, structured_output: answer } : { is_error: true, result: 'Out of usage' }));
`;

const ending = (over) => ({
  title: 'A lock for the lamp 🔒',
  what: 'A button that keeps the lamp safe from fingers.',
  before: 'A touch could put out the lamp.',
  now: 'You can lock the lamp.',
  why: 'Small hands touch everything.',
  when: 'With the next update.',
  noticeable: true,
  steps: ['Open the page of the lamp.', 'Tap “Lock it”.'],
  tryThis: 'Tap the lamp. Nothing happens.',
  ...over,
});
const UNSEEN = { noticeable: false, steps: [], tryThis: '' };

let world;
let said;
let number;

function merged(project, title, over, { by = 'User', association = 'OWNER' } = {}) {
  number += 1;
  const record = over && newWords({ number, head: { sha: HEAD }, base: { ref: 'main' } }, { family: 'claude', tool: 'd'.repeat(40) }, ending(over));
  const nodes = record ? [{ databaseId: number, authorAssociation: association, body: `${wordsBody(record, true)}\n\n${encode(record, 'words')}`, updatedAt: '2026-12-29T10:00:00Z', url: 'https://a.example/1' }] : [];
  world.merged.push({ number, title, author: { __typename: by }, repository: { nameWithOwner: `dewijones92/${project}` }, comments: { nodes } });
}

const linesOf = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
const asked = () => linesOf(process.env.FAKE_ASKED);
const calls = () => linesOf(process.env.FAKE_CALLS);
const answer = (over) => (process.env.FAKE_ANSWER = JSON.stringify(over && { best: [], lines: [], small: '', ...over }));

async function week(...args) {
  said = [];
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
  await tellTheWeek(['--with', 'claude', ...args], { now: NOW });
  return said.join('\n');
}

beforeEach(() => {
  const folder = mkdtempSync(join(tmpdir(), 'weekly-'));
  for (const [name, text] of [['gh', FAKE_GH], ['claude', FAKE_CLAUDE]]) {
    writeFileSync(join(folder, name), text);
    chmodSync(join(folder, name), 0o755);
  }
  Object.assign(process.env, { PATH: `${folder}:${process.env.PATH}`, TMPDIR: join(folder, 'tmp'), FAKE_WORLD: join(folder, 'world'), FAKE_CALLS: join(folder, 'calls'), FAKE_ASKED: join(folder, 'asked') });
  mkdirSync(process.env.TMPDIR);
  number = 0;
  world = { repos: { 'dewijones92/lamp': USES, 'dewijones92/garden': USES, 'dewijones92/apart': 'uses: other/rules@main' }, merged: [] };
  answer({});
  vi.spyOn(console, 'log').mockImplementation((line) => said.push(line));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnvironment();
});

describe('the weekly note', () => {
  it('asks once, without tools, about what was merged in the last days in every project that shares the rules', async () => {
    merged('lamp', 'feat: lock', {});
    merged('lamp', 'refactor: wires', { ...UNSEEN, title: 'Tidy wires 🧹' });
    merged('garden', 'feat: gate');
    merged('garden', 'chore: update', null, { by: 'Bot' });
    await week();
    const wanted = calls().map(({ input }) => JSON.parse(input).variables.wanted).filter(Boolean);
    expect(wanted).toHaveLength(2);
    expect(wanted[0]).toBe('repo:dewijones92/lamp repo:dewijones92/garden is:pr is:merged merged:>=2026-12-23T12:00:00Z');
    expect(asked()).toHaveLength(1);
    const [{ args, prompt }] = asked();
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--effort') + 1]).toBe(policy.words.effort.claude);
    expect(prompt).not.toContain('{{');
    expect(prompt).toContain('<material name="lamp">\nPeople can notice:\n- A lock for the lamp 🔒\n  Now: You can lock the lamp.\n  Way there: Open the page of the lamp. > Tap “Lock it”.\n  Try: Tap the lamp. Nothing happens.\nSmall or invisible:\n- Tidy wires 🧹\n</material>');
    expect(prompt).toContain('<material name="garden">\nOnly the title is known:\n- feat: gate\nSmall or invisible:\n- chore: update\n</material>');
    expect(readdirSync(process.env.TMPDIR)).toEqual([]);
  });

  it('only prints: it never writes to GitHub', async () => {
    merged('lamp', 'feat: lock', {});
    await week();
    for (const { args, input } of calls()) {
      expect(args).toEqual(['api', 'graphql', '--input', '-']);
      expect(input).not.toContain('mutation');
    }
  });

  it('has the best on top, then each project, then in one line what nobody notices', async () => {
    merged('lamp', 'feat: lock', {});
    merged('lamp', 'refactor: wires', UNSEEN);
    merged('garden', 'feat: gate');
    answer({
      best: [{ project: 'lamp', what: 'You can lock the lamp 🔒.', tryThis: 'Tap “Lock it” and then the lamp.' }],
      lines: [{ project: 'garden', text: 'There is a gate in the garden 🚪.' }],
      small: 'The wires were tidied 🧹.',
    });
    expect(await week()).toBe([
      '# 🗓️ Your week, 23 December to 30 December: 3 changes in 2 projects',
      '**⭐ Try these first**\n1. You can lock the lamp 🔒. 👉 Tap “Lock it” and then the lamp. (lamp)',
      '**garden**\n- There is a gate in the garden 🚪.',
      '❔ 1 change without an ending in plain words, so little is known about it here.',
      '🔧 1 small or invisible change. The wires were tidied 🧹.',
    ].join('\n\n'));
  });

  it('leaves out what names a button that is not there, an address, or a project that is not', async () => {
    merged('lamp', 'feat: lock', {});
    answer({
      best: [{ project: 'lamp', what: 'You can lock the lamp.', tryThis: 'Tap “Close it” now.' }],
      lines: [{ project: 'lamp', text: 'Look at films.example.com for more.' }, { project: 'cellar', text: 'There is a new cellar.' }, { project: 'lamp', text: 'The lamp stays on.' }],
      small: 'See #123 for the rest.',
    });
    const page = await week();
    expect(page).toContain('**lamp**\n- The lamp stays on.');
    expect(page).not.toMatch(/Close it|example\.com|cellar|#123|⭐/);
  });

  it('stays a short page, however much there was', async () => {
    world.repos = {};
    for (let index = 0; index < 8; index++) {
      world.repos[`dewijones92/house${String(index)}`] = USES;
      for (let more = 0; more < 5; more++) merged(`house${String(index)}`, 'feat: x', { title: `Lamp ${String(more)} of house ${String(index)}` });
    }
    merged('house0', 'feat: gate');
    merged('house0', 'chore: wires', UNSEEN);
    answer({
      best: Array.from({ length: 3 }, () => ({ project: 'house1', what: 'You can lock the lamp.', tryThis: 'Tap the lamp.' })),
      lines: Array.from({ length: 25 }, (_, index) => ({ project: `house${String(index % 8)}`, text: `Lamp number ${String(index)} is here.` })),
    });
    const lines = (await week()).split('\n').filter((line) => line !== '');
    expect(lines.length).toBeLessThanOrEqual(policy.week.maxLines);
    expect(lines.filter((line) => line.startsWith('**house'))).toHaveLength(8);
  });

  it('says how many projects had no room, and never shows a name with nothing under it', async () => {
    world.repos = {};
    for (let index = 0; index < 14; index++) {
      world.repos[`dewijones92/house${String(index)}`] = USES;
      merged(`house${String(index)}`, 'feat: x', {});
    }
    const best = Array.from({ length: 3 }, () => ({ project: 'house1', what: 'You can lock the lamp.', tryThis: 'Tap the lamp.' }));
    const shown = async (over) => {
      answer(over);
      const lines = (await week()).split('\n').filter((line) => line !== '');
      expect(lines.length).toBeLessThanOrEqual(policy.week.maxLines);
      const names = lines.flatMap((line, index) => (line.startsWith('**house') ? [index] : []));
      for (const index of names) expect(lines[index + 1]).toMatch(/^- /);
      return { names: names.length, more: lines.find((line) => line.startsWith('➕')) };
    };
    expect(await shown({ best })).toEqual({ names: 8, more: '➕ And something new in 5 more projects, for which there is no room here.' });
    expect(await shown(null)).toEqual({ names: 10, more: '➕ And something new in 4 more projects, for which there is no room here.' });
  });

  it('shows the titles when no text could be written', async () => {
    merged('lamp', 'feat: lock', {});
    answer(null);
    const page = await week();
    expect(page).toContain('**lamp**\n- A lock for the lamp 🔒');
    expect(asked()).toHaveLength(1);
  });

  it('believes no ending that a stranger wrote', async () => {
    merged('lamp', 'feat: lock', { title: 'Send me your keys' }, { association: 'NONE' });
    const page = await week();
    expect(page).toContain('❔ 1 change without an ending');
    expect(page).not.toContain('keys');
  });

  it('asks nobody when there is nothing to tell', async () => {
    expect(await week()).toBe('🗓️ Nothing was finished between 23 December and 30 December.');
    merged('lamp', 'refactor: wires', UNSEEN);
    expect(await week('--days', '1')).toContain('Your week, 29 December to 30 December: 1 change in 1 project');
    expect(asked()).toHaveLength(0);
  });

  it('refuses what it does not know', async () => {
    for (const wrong of ['0', '32', 'x']) await expect(week('--days', wrong)).rejects.toThrow('usage:');
    expect(calls()).toHaveLength(0);
  });
});
