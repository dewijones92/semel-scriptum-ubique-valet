import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../review/main.mjs', import.meta.url));
const GRACE_MS = 3000;

export function checkBeside(repo) {
  const child = spawn(process.execPath, [MAIN, '--local', '--settings', '--repo', repo], { stdio: ['ignore', 'pipe', 'ignore'] });
  let said = '';
  child.stdout?.setEncoding('utf8').on('data', (text) => (said += text));
  const ended = new Promise((resolve) => {
    child.on('error', () => resolve(true));
    child.on('close', () => resolve(true));
  });
  return {
    stop: () => child.kill(),
    async tell() {
      let timer;
      const late = new Promise((resolve) => (timer = setTimeout(resolve, GRACE_MS, false)));
      const done = await Promise.race([ended, late]);
      clearTimeout(timer);
      console.error(`\n${(done && said.trim()) || `❓ ${repo}: could not check its settings in time. Try: review-pr --settings --repo ${repo}`}`);
    },
  };
}
