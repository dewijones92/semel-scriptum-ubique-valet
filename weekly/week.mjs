import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { policy, problems, weekSchema, wordsEffort } from '../lib/form.mjs';
import { graphql } from '../lib/github.mjs';
import { plain, plainWordsFrom } from '../lib/judge.mjs';
import { log } from '../review/log.mjs';
import { atMost, part } from '../review/material.mjs';
import { asRead, wrongNames } from '../review/names.mjs';
import { promptFrom, withMaterial } from '../review/review.mjs';
import { askReviewer, familyFrom, whenStopped } from '../review/reviewers.mjs';
import { refusedIn, tidied } from '../review/words.mjs';
import { sharedRepositories } from '../settings/check.mjs';

const USAGE = 'usage: node weekly/main.mjs [--days 1-31] [--with claude|gemini]';
const DAY_MS = 24 * 60 * 60_000;
const LIMIT_MS = 5 * 60_000;
const { maxLines, maxBest, maxCharacters } = policy.week;
const MERGED = `query($wanted: String!, $after: String) {
  search(type: ISSUE, query: $wanted, first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title author { __typename } repository { nameWithOwner }
        comments(last: 50) { nodes { databaseId authorAssociation body updatedAt url } }
      }
    }
  }
}`;

function mergedSince(repos, since) {
  const wanted = [...repos.map((repo) => `repo:${repo}`), 'is:pr', 'is:merged', `merged:>=${since.toISOString().slice(0, 19)}Z`].join(' ');
  const found = [];
  let after = null;
  do {
    const page = graphql(MERGED, { wanted, after })?.search;
    if (!page) throw new Error('GitHub gave no list of what was merged');
    found.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return found;
}

function toldOf({ number, title, author, repository, comments }) {
  const said = comments.nodes.map((one) => ({ id: one.databaseId, author_association: one.authorAssociation, body: one.body, updated_at: one.updatedAt, html_url: one.url }));
  const byBot = author?.__typename === 'Bot';
  const words = byBot ? null : plainWordsFrom(said, number);
  const kind = byBot || words?.noticeable === false ? 'small' : words ? 'seen' : 'unknown';
  return { project: repository.nameWithOwner.split('/')[1], title: words?.title ?? title, words, kind };
}

const isSeen = ({ kind }) => kind === 'seen';
const titlesOf = (things, wanted) => things.filter(({ kind }) => kind === wanted).map(({ title }) => `- ${title}`);

function byProject(all) {
  const projects = new Map();
  for (const one of all) projects.set(one.project, [...(projects.get(one.project) ?? []), one]);
  return [...projects].map(([name, things]) => ({ name, things, seen: things.filter(isSeen) })).sort((a, b) => b.seen.length - a.seen.length || b.things.length - a.things.length);
}

function materialFrom(projects) {
  const each = Math.floor(maxCharacters / projects.length);
  const about = ({ title, words: { now, steps, tryThis } }) => `- ${title}\n  Now: ${now}\n  Way there: ${steps.join(' > ')}\n  Try: ${tryThis}`;
  return projects.map(({ name, things, seen }) => {
    const groups = [['People can notice:', seen.map(about)], ['Only the title is known:', titlesOf(things, 'unknown')], ['Small or invisible:', titlesOf(things, 'small')]];
    return part(name, atMost(groups.filter(([, lines]) => lines.length > 0).flatMap(([title, lines]) => [title, ...lines]).join('\n'), each));
  }).join('\n\n');
}

function wrongIn(at, text, material) {
  return [...refusedIn(at, text), ...wrongNames({ [at]: text }, { texts: [], all: material })];
}

function checked(form, projects, material) {
  const known = (name) => projects.some((project) => project.name === name);
  const read = asRead(material);
  const keep = (at, project, ...texts) => {
    const wrong = [...(known(project) ? [] : [`form.${at} names ${project}, which has nothing this week`]), ...texts.flatMap((text) => wrongIn(at, text, read))];
    wrong.forEach((one) => log(`left out: ${one}`));
    return wrong.length === 0;
  };
  const best = form.best.slice(0, maxBest).filter(({ project, what, tryThis }, index) => keep(`best[${String(index)}]`, project, what, tryThis));
  const lines = new Map(projects.map(({ name }) => [name, []]));
  for (const { project, text } of form.lines) if (keep('lines', project, text)) lines.get(project).push(text);
  return { best, lines, small: keep('small', projects[0].name, form.small) ? form.small : '' };
}

const day = (date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const roomFor = (best) => maxLines - 3 - (best > 0 ? best + 1 : 0);
const several = (count, one, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

function pageOf({ best, lines, small }, projects, since, until) {
  const all = projects.flatMap(({ things }) => things);
  const [unseen, unknown] = ['small', 'unknown'].map((kind) => all.filter((one) => one.kind === kind).length);
  const shown = projects.filter(({ name, seen }) => lines.get(name)?.length > 0 || (seen.length > 0 && best.every(({ project }) => project !== name)));
  const free = roomFor(best.length);
  const fit = shown.length * 2 <= free ? shown.length : Math.floor((free - 1) / 2);
  const unshown = shown.length - fit;
  let room = free - fit - (unshown > 0 ? 1 : 0);
  const parts = shown.slice(0, fit).map(({ name, seen }, index) => {
    const share = Math.ceil(room / (fit - index));
    const told = lines.get(name).length > 0 ? lines.get(name) : seen.map(({ title }) => title);
    const here = told.slice(0, Math.min(share, room));
    room -= here.length;
    return [`**${name}**`, ...here.map((text) => `- ${plain(text)}`)].join('\n');
  });
  return [
    `# 🗓️ Your week, ${day(since)} to ${day(until)}: ${several(all.length, 'change')} in ${several(projects.length, 'project')}`,
    ...(best.length > 0 ? [['**⭐ Try these first**', ...best.map(({ project, what, tryThis }, index) => `${String(index + 1)}. ${plain(what)} 👉 ${plain(tryThis)} (${project})`)].join('\n')] : []),
    ...parts,
    ...(unshown > 0 ? [`➕ And something new in ${several(unshown, 'more project')}, for which there is no room here.`] : []),
    ...(unknown > 0 ? [`❔ ${several(unknown, 'change')} without an ending in plain words, so little is known about ${unknown === 1 ? 'it' : 'them'} here.`] : []),
    ...(unseen > 0 ? [`🔧 ${several(unseen, 'small or invisible change')}. ${plain(small)}`.trim()] : []),
  ].join('\n\n');
}

async function askOnce(projects, material, family) {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'week-'));
  const removeFolder = () => rmSync(folder, { recursive: true, force: true });
  const listenNoMore = whenStopped(removeFolder);
  try {
    const lines = roomFor(maxBest) - projects.length;
    const asked = promptFrom('../weekly/week.md').replace('{{lines}}', String(Math.max(1, lines)));
    const prompt = withMaterial(asked, `\n\n${material}`, family, folder);
    const form = tidied(await askReviewer(family, { prompt, schema: weekSchema, folder, timeout: LIMIT_MS, effort: wordsEffort(family), withoutTools: true }));
    const wrong = problems(form, weekSchema);
    if (wrong.length > 0) throw new Error(wrong.join('; '));
    return checked(form, projects, material);
  } catch (error) {
    log(`no text was written, so only the titles are shown: ${error.message}`);
    return { best: [], lines: new Map(projects.map(({ name }) => [name, []])), small: '' };
  } finally {
    listenNoMore();
    removeFolder();
  }
}

export async function tellTheWeek(args, { now = new Date() } = {}) {
  const { values } = parseArgs({ args, options: { days: { type: 'string', default: '7' }, with: { type: 'string' } } });
  const days = Number(values.days);
  const family = values.with ?? familyFrom(process.env);
  if (!Number.isInteger(days) || days < 1 || days > 31 || !Object.hasOwn(policy.reviewers, family ?? '')) throw new Error(USAGE);
  const since = new Date(now.getTime() - days * DAY_MS);
  const repos = sharedRepositories().map(({ repo }) => repo);
  const projects = repos.length > 0 ? byProject(mergedSince(repos, since).map(toldOf)) : [];
  if (projects.length === 0) return console.log(`🗓️ Nothing was finished between ${day(since)} and ${day(now)}.`);
  const things = projects.flatMap(({ things: all }) => all);
  log(`${several(things.length, 'pull request')} in ${several(projects.length, 'project')}, ${String(things.filter(({ words }) => words).length)} of them with an ending in plain words`);
  const written = things.some(isSeen) ? await askOnce(projects, materialFrom(projects), family) : { best: [], lines: new Map(), small: '' };
  console.log(pageOf(written, projects, since, now));
}
