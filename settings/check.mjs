import { SWITCH } from '../lib/evidence.mjs';
import { policy } from '../lib/form.mjs';
import { ApiFailed, getUnlessRefused, graphql } from '../lib/github.mjs';
import { MIN_ANSWER_CHARS } from '../lib/judge.mjs';

const { tool, repository: wanted } = policy;
export const EXCEPTIONS = wanted.exceptions;
const RENOVATE = 'renovate.json';
const PRESETS = [`github>${tool.repo}`, `local>${tool.repo}`];
const WORKFLOWS = ['.github/workflows/ai-review.yml', '.github/workflows/pr-quality.yml'];
const PATHS = [...WORKFLOWS, RENOVATE, SWITCH, EXCEPTIONS];
const FOLLOWS_MAIN = new RegExp(`^\\s*(?:- )?uses:\\s*["']?${tool.repo}/[^\\s@]+@${tool.branch}(?![\\w./-])`, 'm');
const RULESETS = 'Settings > Rules > Rulesets';
const SECURITY = 'Settings > Advanced Security';
const IDS = [
  'workflows',
  'delete-branch',
  ...Object.keys(wanted.security),
  'vulnerability-alerts',
  'ruleset',
  ...Object.keys(wanted.rules),
  'no-bypass',
  ...Object.keys(wanted.checks),
  'own-checks',
  'renovate',
  'evidence',
];

const FILES = PATHS.map((path, index) => `file${String(index)}: object(expression: "HEAD:${path}") { ... on Blob { text } }`).join('\n');
const ONE = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { nameWithOwner ${FILES} }
}`;
const ALL = `query($owner: String!, $after: String) {
  repositoryOwner(login: $owner) {
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, isArchived: false) {
      pageInfo { hasNextPage endCursor }
      nodes { nameWithOwner ${FILES} }
    }
  }
}`;

const right = (id) => ({ id, state: 'right' });
const differs = (id, text, fix) => ({ id, state: 'differs', text, fix });
const unknown = (id, text) => ({ id, state: 'unknown', text });

function filesFrom(node) {
  return Object.fromEntries(PATHS.map((path, index) => [path, node[`file${String(index)}`]?.text ?? null]));
}

function filesOf(repo) {
  const [owner, name] = repo.split('/');
  const node = graphql(ONE, { owner, name })?.repository;
  if (!node) throw new ApiFailed(`GitHub shows no repository ${repo}`);
  return filesFrom(node);
}

const isShared = (files) => WORKFLOWS.some((path) => files[path]?.includes(`${tool.repo}/`));

export function sharedRepositories() {
  const [owner] = tool.repo.split('/');
  const found = [];
  let after = null;
  do {
    const page = graphql(ALL, { owner, after })?.repositoryOwner?.repositories;
    if (!page) throw new ApiFailed(`GitHub shows no repositories of ${owner}`);
    found.push(...page.nodes.map((node) => ({ repo: node.nameWithOwner, files: filesFrom(node) })));
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return found.filter(({ files }) => isShared(files));
}

function answerTo(path) {
  try {
    return { value: getUnlessRefused(path) };
  } catch (error) {
    if (!(error instanceof ApiFailed)) throw error;
    return { error };
  }
}

function workflows(files) {
  const wrong = WORKFLOWS.filter((path) => !FOLLOWS_MAIN.test(files[path] ?? ''));
  if (wrong.length === 0) return right('workflows');
  return differs('workflows', `${wrong.join(' and ')} does not run the shared workflow at @${tool.branch}`, 'copy it from the README of the shared rules');
}

function deleteBranch(about) {
  const actual = about.delete_branch_on_merge;
  if (typeof actual !== 'boolean') return unknown('delete-branch', 'GitHub shows it only to an admin');
  if (actual === wanted.deleteBranchOnMerge) return right('delete-branch');
  return differs('delete-branch', 'a branch stays after its pull request is merged', 'Settings > General > "Automatically delete head branches"');
}

function security(about) {
  return Object.entries(wanted.security).map(([id, key]) => {
    const status = about.security_and_analysis?.[key]?.status;
    if (status === 'enabled') return right(id);
    if (status === 'disabled') return differs(id, `${id.replace('-', ' ')} is off`, `turn it on in ${SECURITY}`);
    return unknown(id, 'GitHub did not say. It tells only an admin, and not for every private repository');
  });
}

function vulnerabilityAlerts(repo) {
  const { error } = answerTo(`repos/${repo}/vulnerability-alerts`);
  const off = error?.absent && /alerts are disabled/i.test(error.said);
  if (error && !off) return unknown('vulnerability-alerts', error.said);
  if (!off === wanted.vulnerabilityAlerts) return right('vulnerability-alerts');
  return differs('vulnerability-alerts', "they are off, so Renovate's security updates never start", `turn on Dependabot alerts in ${SECURITY}`);
}

function bypass(repo, rules) {
  const answers = [...new Set(rules.map((rule) => rule.ruleset_id))].map((id) => answerTo(`repos/${repo}/rulesets/${String(id)}`));
  const open = answers.filter(({ value }) => value?.bypass_actors?.length > wanted.bypassActors);
  if (open.length > 0) return differs('no-bypass', `someone may bypass ${open.map(({ value }) => `"${value.name}"`).join(', ')}`, `empty its bypass list in ${RULESETS}`);
  const unread = answers.find(({ value }) => !Array.isArray(value?.bypass_actors));
  return unread ? unknown('no-bypass', unread.error?.said ?? 'GitHub shows the bypass list only to an admin') : right('no-bypass');
}

function checks(repo, rules) {
  const required = rules.filter((rule) => rule.type === 'required_status_checks').flatMap((rule) => rule.parameters.required_status_checks);
  const names = { ...wanted.checks, ...(repo.toLowerCase() === tool.repo.toLowerCase() ? wanted.checksInThisRepository : {}) };
  const shared = Object.entries(names).map(([id, name]) => {
    const entries = required.filter((entry) => entry.context === name);
    if (entries.length === 0) return differs(id, `"${name}" is not a required check`, `require it in ${RULESETS}, with ${wanted.checksFrom.name} as its source`);
    if (entries.some((entry) => entry.integration_id === wanted.checksFrom.id)) return right(id);
    return differs(id, `"${name}" counts from any source, so one set by hand would pass`, `choose ${wanted.checksFrom.name} as its source in ${RULESETS}`);
  });
  const known = [...Object.values(wanted.checks), ...Object.values(names)];
  const own = required.some((entry) => !known.includes(entry.context));
  return [...shared, own ? right('own-checks') : differs('own-checks', "none of the repository's own tests is a required check", `require at least one in ${RULESETS}`)];
}

function ruleset(repo, branch) {
  const { value: rules, error } = answerTo(`repos/${repo}/rules/branches/${encodeURIComponent(branch)}?per_page=100`);
  if (error) return [unknown('ruleset', error.said)];
  if (rules.length === 0) return [differs('ruleset', `no active ruleset covers ${branch}`, `add one in ${RULESETS}, as the README of the shared rules says`)];
  const types = rules.map((rule) => rule.type);
  return [
    right('ruleset'),
    ...Object.entries(wanted.rules).map(([id, type]) =>
      types.includes(type) ? right(id) : differs(id, `the ruleset of ${branch} has no "${type}" rule`, `add it in ${RULESETS}`),
    ),
    bypass(repo, rules),
    ...checks(repo, rules),
  ];
}

function renovate(files) {
  const fix = `"extends": ["${PRESETS[0]}"]`;
  if (files[RENOVATE] === null) return differs('renovate', `there is no ${RENOVATE}`, `add one with ${fix}`);
  try {
    if ([JSON.parse(files[RENOVATE]).extends].flat().some((preset) => PRESETS.includes(preset))) return right('renovate');
  } catch {
    return unknown('renovate', `${RENOVATE} is not plain JSON`);
  }
  return differs('renovate', `${RENOVATE} does not extend the shared settings`, `add ${fix}`);
}

function evidence(files) {
  if (files[SWITCH] !== null) return right('evidence');
  return { id: 'evidence', state: 'suggestion', text: 'pull requests are not asked for evidence', fix: 'optional, see "Asking for evidence" in the README of the shared rules' };
}

function withExceptions(findings, files) {
  if (files[EXCEPTIONS] === null) return findings;
  let stated;
  try {
    stated = Object.entries(JSON.parse(files[EXCEPTIONS]));
  } catch {
    return [...findings, differs('exceptions', `${EXCEPTIONS} is not valid JSON, so it excuses nothing`, 'write {"renovate": "the reason"}')];
  }
  const reasons = new Map(stated.map(([id, reason]) => [id, typeof reason === 'string' ? reason.trim().replace(/\s+/g, ' ') : '']));
  const good = (id) => IDS.includes(id) && reasons.get(id).length >= MIN_ANSWER_CHARS;
  const wrong = [...reasons.keys()].filter((id) => !good(id));
  const judged = findings.map((finding) =>
    ['differs', 'suggestion'].includes(finding.state) && reasons.has(finding.id) && good(finding.id)
      ? { id: finding.id, state: 'exception', text: `${finding.text}, on purpose: ${reasons.get(finding.id)}` }
      : finding,
  );
  if (wrong.length === 0) return judged;
  const fix = `use one of ${IDS.join(', ')}, with a reason of at least ${String(MIN_ANSWER_CHARS)} characters`;
  return [...judged, differs('exceptions', `${EXCEPTIONS} says nothing usable for ${wrong.map((id) => JSON.stringify(id)).join(', ')}`, fix)];
}

export function checkRepository(repo, known) {
  try {
    const files = known ?? filesOf(repo);
    if (!isShared(files)) return { repo, shared: false, findings: [] };
    const about = getUnlessRefused(`repos/${repo}`);
    if (!about?.default_branch) throw new Error('GitHub did not name the default branch');
    const findings = [
      workflows(files),
      deleteBranch(about),
      ...security(about),
      vulnerabilityAlerts(repo),
      ...ruleset(repo, about.default_branch),
      renovate(files),
      evidence(files),
    ];
    return { repo, shared: true, findings: withExceptions(findings, files) };
  } catch (error) {
    return { repo, failed: error.said ?? error.message, findings: [] };
  }
}
