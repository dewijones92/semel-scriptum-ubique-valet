import { policy } from '../lib/form.mjs';
import { log } from '../review/log.mjs';
import { EXCEPTIONS, checkRepository, sharedRepositories } from './check.mjs';

const MARKS = { differs: '❌', unknown: '❓', suggestion: '💡', exception: '🙂' };
const AFTERWARDS = `Settings are the owner's to change. Agents: show this to the owner and ask first. This blocks no pull request.
If one differs on purpose, say why in ${EXCEPTIONS} on the default branch: {"renovate": "the reason"}`;

const countIn = ({ findings }, state) => findings.filter((finding) => finding.state === state).length;
const isRight = (result) => !result.failed && countIn(result, 'differs') + countIn(result, 'unknown') === 0;

function heading(result) {
  const { repo, shared, failed } = result;
  const [wrong, unread] = [countIn(result, 'differs'), countIn(result, 'unknown')];
  if (failed) return `❓ ${repo}: could not check its settings: ${failed}`;
  if (!shared) return `➖ ${repo} does not use the shared workflows, so there is nothing to compare`;
  if (isRight(result)) return `✅ ${repo}: its settings follow the shared rules`;
  const parts = [wrong > 0 && `${String(wrong)} not as in the shared rules`, unread > 0 && `${String(unread)} could not be checked`];
  return `${wrong > 0 ? MARKS.differs : MARKS.unknown} ${repo}: settings: ${parts.filter(Boolean).join(', ')}`;
}

export function report(result) {
  const told = Object.keys(MARKS).flatMap((state) => result.findings.filter((finding) => finding.state === state));
  const lines = told.map(({ id, state, text, fix }) => `  ${MARKS[state]} ${id}: ${state === 'unknown' ? 'could not check: ' : ''}${text}${fix ? `. Fix: ${fix}` : ''}`);
  return [heading(result), ...lines].join('\n');
}

export function tellSettings(repo) {
  let entries = [{ repo }];
  if (!repo)
    try {
      log(`looking for the repositories that use ${policy.tool.repo}`);
      entries = sharedRepositories();
      log(`reading the settings of ${String(entries.length)}, which takes a few seconds each`);
    } catch (error) {
      console.log(`❓ could not list the repositories that use ${policy.tool.repo}: ${error.said ?? error.message}`);
      process.exitCode = 1;
      return;
    }
  let wrong = false;
  let unread = false;
  for (const { repo: name, files } of entries) {
    const result = checkRepository(name, files);
    console.log(report(result));
    wrong ||= countIn(result, 'differs') > 0;
    unread ||= !isRight(result);
  }
  if (wrong) console.log(`\n${AFTERWARDS}`);
  if (unread) process.exitCode = 1;
}
