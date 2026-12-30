import { lineOf } from '../lib/evidence.mjs';
import { policy } from '../lib/form.mjs';
import { plain } from '../lib/judge.mjs';
import { changeIn, withCopy } from './kept.mjs';
import { changedTexts, cutChange, namesNear, namesOf } from './names.mjs';

const MERGED = 'This is merged already. It may have been merged without a review, and it is not known whether it is out yet.\n\n';

export function atMost(text, most) {
  return text.length <= most ? text : `${text.slice(0, most)}\n[… cut off here, because it is too long]`;
}

export function part(name, text) {
  return `<material name="${name}">\n${text.replaceAll('</material', '<\\/material').trim()}\n</material>`;
}

function claimsIn(evidence) {
  const told = evidence.verdicts.map(({ claim, settled, why }) => `- ${lineOf(claim)}\n  - ${settled ? 'Proven' : 'NOT proven'}: ${plain(why)}`);
  const notJudged = evidence.unjudged.map((claim) => `- ${lineOf(claim)}\n  - No judgement of it counts today, so it is not known whether it was proven.`);
  return [...told, ...notJudged].join('\n') || evidence.text;
}

function aboutTheProject({ git, newest }) {
  try {
    return git('show', `${newest}:${policy.words.about}`);
  } catch (error) {
    if (error.status === 128) return null;
    throw error;
  }
}

function changeFor({ git, start }, sha, most) {
  const change = changeIn(git, start, sha);
  const diff = change.text('--unified=1');
  const { shown, cut, left } = cutChange(diff, most);
  const more = [...cut.map((path) => `- ${path}: only its beginning is here`), ...left.map((path) => `- ${path}: not here`)];
  const told = more.length > 0 ? `This is not the whole change, which is too long. Do not guess what the rest does.\n${more.slice(0, 60).join('\n')}\n\n` : '';
  return { files: change.files(), texts: changedTexts(diff), text: `${told}${change.stat('--stat-width=120', '--stat-count=60')}\n\n${shown}` };
}

export function materialFor(repo, pr, { evidence }) {
  const most = policy.words.maxCharacters;
  const sha = pr.head.sha;
  return withCopy(repo, pr, (copy) => {
    const names = namesOf(copy.git, sha);
    const change = changeFor(copy, sha, most.change);
    const about = aboutTheProject(copy);
    const near = namesNear(copy.git, sha, change.files, names, most.names);
    const parts = [
      part('request', atMost(`# ${pr.title}\n\n${pr.merged ? MERGED : ''}${pr.body ?? ''}`, most.request)),
      ...(evidence ? [part('claims', atMost(claimsIn(evidence), most.claims))] : []),
      ...(about ? [part('project', atMost(about, most.about))] : []),
      ...(near ? [part('names', near)] : []),
      part('change', change.text),
    ];
    return { text: `\n\n${parts.join('\n\n')}`, names: { ...names, ...change.texts } };
  });
}
