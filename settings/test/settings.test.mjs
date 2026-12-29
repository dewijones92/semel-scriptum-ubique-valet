import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { policy } from '../../lib/form.mjs';
import { rememberEnvironment } from '../../lib/test/environment.mjs';
import { run } from '../../review/review.mjs';

vi.hoisted(() => {
  process.env.GH_RETRY_MS = '0';
});

const REPO = 'owner/repo';
const TOOL = policy.tool.repo;
const ACTIONS = policy.repository.checksFrom.id;
const EXCEPTIONS = policy.repository.exceptions;
const ABOUT = `repos/${REPO}`;
const ALERTS = `repos/${REPO}/vulnerability-alerts`;
const RULES = `repos/${REPO}/rules/branches/main`;
const RULESET = `repos/${REPO}/rulesets/1`;
const restoreEnvironment = rememberEnvironment();

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const world = JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8'));
const fail = (said) => {
  console.error(said);
  process.exit(1);
};
const input = readFileSync(0, 'utf8');
appendFileSync(process.env.FAKE_CALLS, JSON.stringify({ args, input }) + '\\n');
if (world.offline) fail('error connecting to api.github.com');
if (args[1] === 'graphql') {
  const { query, variables } = JSON.parse(input);
  const node = (nameWithOwner) => ({
    nameWithOwner,
    ...Object.fromEntries([...query.matchAll(/(\\w+): object\\(expression: "HEAD:([^"]+)"\\)/g)].map(([, alias, path]) => {
      const text = world.files[nameWithOwner]?.[path];
      return [alias, text === undefined ? null : { text }];
    })),
  });
  const names = Object.keys(world.files);
  const at = Number(variables.after ?? 0);
  const repositories = { pageInfo: { hasNextPage: at + 1 < names.length, endCursor: String(at + 1) }, nodes: names.slice(at, at + 1).map(node) };
  console.log(JSON.stringify({ data: variables.name ? { repository: node(variables.owner + '/' + variables.name) } : { repositoryOwner: { repositories } } }));
} else {
  const answer = world.answers[args[1].split('?')[0]];
  if (answer === undefined) fail('gh: Not Found (HTTP 404)');
  if (answer?.refusal) fail(answer.refusal);
  if (answer !== null) console.log(JSON.stringify(answer));
}
`;

let world;
let said;

const uses = (name) => `jobs:\n  gate:\n    uses: ${TOOL}/.github/workflows/${name}.yml@main\n`;
const files = () => ({
  '.github/workflows/ai-review.yml': uses('ai-review'),
  '.github/workflows/pr-quality.yml': uses('pr-quality'),
  'renovate.json': JSON.stringify({ extends: [`github>${TOOL}`] }),
  '.github/evidence.json': '{}',
});
const about = () => ({
  default_branch: 'main',
  delete_branch_on_merge: true,
  security_and_analysis: { secret_scanning: { status: 'enabled' }, secret_scanning_push_protection: { status: 'enabled' } },
});
const rulesWith = (checks) => [
  ...['pull_request', 'deletion', 'non_fast_forward'].map((type) => ({ type, ruleset_id: 1 })),
  { type: 'required_status_checks', ruleset_id: 1, parameters: { required_status_checks: checks } },
];
const REVIEW = { context: 'AI review', integration_id: ACTIONS };
const QUALITY = { context: 'pr-quality / pr-quality', integration_id: ACTIONS };
const OWN = { context: 'Gate (unit)' };

async function settings(...args) {
  said = [];
  process.exitCode = undefined;
  writeFileSync(process.env.FAKE_WORLD, JSON.stringify(world));
  await run(['--settings', ...(args.length > 0 ? args : ['--repo', REPO])], null);
  const code = process.exitCode;
  process.exitCode = undefined;
  return { text: said.join('\n'), code };
}

const calls = () => readFileSync(process.env.FAKE_CALLS, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

beforeEach(() => {
  const folder = mkdtempSync(join(tmpdir(), 'settings-'));
  writeFileSync(join(folder, 'gh'), FAKE_GH);
  chmodSync(join(folder, 'gh'), 0o755);
  Object.assign(process.env, { PATH: `${folder}:${process.env.PATH}`, FAKE_WORLD: join(folder, 'world.json'), FAKE_CALLS: join(folder, 'calls') });
  world = {
    files: { [REPO]: files() },
    answers: { [ABOUT]: about(), [ALERTS]: null, [RULES]: rulesWith([REVIEW, QUALITY, OWN]), [RULESET]: { name: 'Protect main', bypass_actors: [] } },
  };
  vi.spyOn(console, 'log').mockImplementation((line) => said.push(line));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnvironment();
  process.exitCode = undefined;
});

const off = { refusal: 'gh: Vulnerability alerts are disabled. (HTTP 404)' };
const refused = { refusal: 'gh: Upgrade to GitHub Pro (HTTP 403)' };
const file = (path, text) => () => (world.files[REPO][path] = text);
const answer = (path, value) => () => (world.answers[path] = value);
const setting = (over) => answer(ABOUT, { ...about(), ...over });
const scanning = (over) => setting({ security_and_analysis: { ...about().security_and_analysis, ...over } });

describe('settings that follow the rules', () => {
  it('are all right, in one line', async () => {
    expect(await settings()).toEqual({ text: `✅ ${REPO}: its settings follow the shared rules`, code: undefined });
  });

  it('are only ever read', async () => {
    await settings();
    for (const { args, input } of calls()) {
      if (args[1] === 'graphql') {
        expect(args).toEqual(['api', 'graphql', '--input', '-']);
        expect(JSON.parse(input).query).toMatch(/^query/);
      } else {
        expect(args).toEqual(['api', expect.stringMatching(/^repos\//)]);
        expect(input).toBe('');
      }
    }
  });

  it('are the plain check name in the repository of the rules itself', async () => {
    const move = (path) => path.replace(REPO, TOOL);
    world.files = { [TOOL]: { ...files(), 'renovate.json': JSON.stringify({ extends: [`local>${TOOL}`] }) } };
    world.answers = Object.fromEntries(Object.entries(world.answers).map(([path, value]) => [move(path), value]));
    world.answers[move(RULES)] = rulesWith([REVIEW, { ...QUALITY, context: 'pr-quality' }, OWN]);
    expect((await settings('--repo', TOOL)).text).toContain('✅');
  });

  it('do not matter in a repository that does not use the workflows', async () => {
    world.files[REPO] = {};
    expect(await settings()).toEqual({ text: expect.stringContaining('➖'), code: undefined });
    expect(calls()).toHaveLength(1);
  });
});

describe('a setting that differs is named with its fix', () => {
  it.each([
    ['workflows', file('.github/workflows/pr-quality.yml', `uses: ${TOOL}/.github/workflows/pr-quality.yml@v1`), 'pr-quality.yml does not run the shared workflow'],
    ['delete-branch', setting({ delete_branch_on_merge: false }), 'Automatically delete head branches'],
    ['secret-scanning', scanning({ secret_scanning: { status: 'disabled' } }), 'secret scanning is off'],
    ['push-protection', scanning({ secret_scanning_push_protection: { status: 'disabled' } }), 'push protection is off'],
    ['vulnerability-alerts', answer(ALERTS, off), 'turn on Dependabot alerts'],
    ['ruleset', answer(RULES, []), 'no active ruleset covers main'],
    ['pull-requests-only', answer(RULES, rulesWith([REVIEW, QUALITY, OWN]).slice(1)), 'no "pull_request" rule'],
    ['no-deletion', answer(RULES, rulesWith([REVIEW, QUALITY, OWN]).filter(({ type }) => type !== 'deletion')), 'no "deletion" rule'],
    ['no-force-push', answer(RULES, rulesWith([REVIEW, QUALITY, OWN]).filter(({ type }) => type !== 'non_fast_forward')), 'no "non_fast_forward" rule'],
    ['no-bypass', answer(RULESET, { name: 'Protect main', bypass_actors: [{ actor_type: 'RepositoryRole' }] }), 'may bypass "Protect main"'],
    ['ai-review', answer(RULES, rulesWith([QUALITY, OWN])), '"AI review" is not a required check'],
    ['ai-review', answer(RULES, rulesWith([{ context: 'AI review' }, QUALITY, OWN])), '"AI review" counts from any source'],
    ['pr-quality', answer(RULES, rulesWith([REVIEW, { ...QUALITY, integration_id: 1 }, OWN])), '"pr-quality / pr-quality" counts from any source'],
    ['own-checks', answer(RULES, rulesWith([REVIEW, QUALITY])), "none of the repository's own tests"],
    ['renovate', file('renovate.json', undefined), 'there is no renovate.json'],
    ['renovate', file('renovate.json', '{"extends": ["config:recommended"]}'), 'does not extend the shared settings'],
  ])('%s', async (id, change, text) => {
    change();
    const told = await settings();
    expect(told.code).toBe(1);
    expect(told.text).toContain(`❌ ${REPO}: settings: 1 not as in the shared rules`);
    const [line, ...others] = told.text.split('\n').filter((one) => one.startsWith('  '));
    expect(others).toEqual([]);
    expect(line).toContain(`❌ ${id}: `);
    expect(line).toContain(text);
    expect(line).toContain('. Fix: ');
    expect(told.text).toContain('ask first');
  });

  it('but missing evidence is only a suggestion', async () => {
    file('.github/evidence.json', undefined)();
    const { text, code } = await settings();
    expect(text).toMatch(/^✅.*\n {2}💡 evidence: /);
    expect(code).toBeUndefined();
  });
});

describe('what cannot be read is never called fine', () => {
  it('without the rights of an admin', async () => {
    world.answers = { [ABOUT]: { default_branch: 'main' }, [RULES]: world.answers[RULES], [RULESET]: { name: 'Protect main' } };
    const { text, code } = await settings();
    expect(code).toBe(1);
    expect(text).not.toMatch(/✅|❌/);
    expect(text).toContain('5 could not be checked');
    for (const id of ['delete-branch', 'secret-scanning', 'push-protection', 'vulnerability-alerts', 'no-bypass']) expect(text).toContain(`❓ ${id}: could not check: `);
  });

  it('when GitHub refuses the ruleset, which it then asks for only once', async () => {
    answer(RULES, refused)();
    const { text } = await settings();
    expect(text).toContain('❓ ruleset: could not check: Upgrade to GitHub Pro');
    expect(text).not.toMatch(/✅|❌/);
    expect(calls().filter(({ args }) => args[1].startsWith(RULES))).toHaveLength(1);
  });

  it('when GitHub shows a ruleset but not who may bypass it', async () => {
    answer(RULESET, refused)();
    expect((await settings()).text).toContain('❓ no-bypass: could not check');
  });

  it('when a renovate.json is no plain JSON', async () => {
    file('renovate.json', '{ // why\n}')();
    expect((await settings()).text).toContain('❓ renovate: could not check');
  });

  it('offline', async () => {
    world.offline = true;
    expect(await settings()).toEqual({ text: `❓ ${REPO}: could not check its settings: error connecting to api.github.com`, code: 1 });
    expect(await settings('--all')).toEqual({ text: expect.stringMatching(/^❓ could not list the repositories/), code: 1 });
  });

  it('when the answer makes no sense', async () => {
    answer(ABOUT, [])();
    expect((await settings()).text).toMatch(/^❓.*could not check its settings/);
  });
});

describe('a deliberate exception', () => {
  const except = (exceptions) => file(EXCEPTIONS, typeof exceptions === 'string' ? exceptions : JSON.stringify(exceptions))();

  it('is told with its reason and is no fault', async () => {
    file('renovate.json', undefined)();
    except({ renovate: 'Dependabot does this here,\n see ADR 0051' });
    const { text, code } = await settings();
    expect(text).toMatch(/^✅.*\n {2}🙂 renovate: there is no renovate\.json, on purpose: Dependabot does this here, see ADR 0051$/);
    expect(code).toBeUndefined();
  });

  it('excuses only what it names', async () => {
    file('renovate.json', undefined)();
    setting({ delete_branch_on_merge: false })();
    except({ renovate: 'Dependabot does this here' });
    const { text } = await settings();
    expect(text).toContain('1 not as in the shared rules');
    expect(text).toContain('❌ delete-branch');
  });

  it('does not hide what could not be read', async () => {
    answer(RULES, refused)();
    except({ ruleset: 'This repository is private' });
    expect((await settings()).text).toContain('❓ ruleset');
  });

  it.each([
    ['without a reason', { renovate: 'no' }, '"renovate"'],
    ['that is no text', { renovate: true }, '"renovate"'],
    ['for something that is not checked', { renovat: 'Dependabot does this here' }, '"renovat"'],
    ['in a broken file', '{', 'not valid JSON'],
  ])('%s does not count', async (_, exceptions, text) => {
    file('renovate.json', undefined)();
    except(exceptions);
    const told = await settings();
    expect(told.text).toContain('❌ renovate');
    expect(told.text).toMatch(/❌ exceptions: /);
    expect(told.text).toContain(text);
    expect(told.code).toBe(1);
  });
});

describe('every repository of the owner', () => {
  it('that uses the workflows is checked, over all pages', async () => {
    world.files = { 'owner/first': files(), 'owner/other': {}, [REPO]: files() };
    const { text, code } = await settings('--all');
    expect(text).toContain('❓ owner/first: could not check its settings: Not Found');
    expect(text).toContain(`✅ ${REPO}`);
    expect(text).not.toContain('owner/other');
    expect(code).toBe(1);
  });

  it('is not mixed with one repository or with a review', async () => {
    await expect(settings('--all', '--repo', REPO)).rejects.toThrow('usage');
    await expect(settings('7')).rejects.toThrow('usage');
    await expect(run(['7', '--all', '--with', 'claude'], 'd'.repeat(40))).rejects.toThrow('usage');
  });
});
