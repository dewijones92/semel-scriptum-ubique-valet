# How we work 🤝

The rules for agents in all my repositories, so that no repository repeats them. Where a repository's own `CLAUDE.md` or
`AGENTS.md` says otherwise, that wins.

## Building 🔨

- **Never a second version of something.** Before you write code, look for the module that already does the job and extend it.
  Code that two modules need moves to a shared one. When you find two versions of one thing, merge them.
- **The same thing looks and behaves the same everywhere.** When a change touches one place, check the places like it. Ask
  before you build an exception.
- **A bug fix starts with a test that fails.** Then make it pass.
- **Look at the screen** after a change to it. Green tests have hidden broken pages before.
- **Anything slow that a person starts shows itself**: what it is doing while it runs, then ✅ or ❌. Never silence.
- **Log what was decided and why**, and why nothing happened. Start those lines with `dewidebug` and leave them in.
- **No new code comments.** The why goes in the commit message, the pull request or a decision record.
- **Docs change with the code**, in the same pull request. A stale doc is worse than none.
- **A warning is either fixed or suppressed on its own line**, with the reason in the commit message.

## Pull requests 📬

- **Every change is one.** Nothing is pushed straight to the default branch.
- **Prefer fewer, bigger ones.** Each costs a build, a review and a deploy. Put related work into one, with a commit for each
  step. Start a separate one only for unrelated work, or for something urgent.
- **One builds, another reviews.** Run `review-pr <number>` after you open it and after each push. Check each finding against
  the code, then fix it or say why not. [How that works](README.md).
- **Say what is true now, and let CI prove it**, where the repository has a `.github/evidence.json`. Write the claims when you
  open the pull request, and add the test or screenshot step that proves each one. [How that works](README.md).
- **Screenshots and logs hold only test data.** In a public repository anyone can see them.
- **Leave builds, tests and linting to CI on a machine that is not meant for them**, such as the Raspberry Pi. Elsewhere, quick
  checks before a push are welcome. Then watch CI to its end, and fix a red run first.
- **Merge your own when every check is green**, unless the owner asked to see it first. Watch the deploy to its end too.
- **Never weaken a gate to get past it.** Rulesets and required checks are the owner's to change. If a check is stuck or
  broken, say so and stop there.

## A batch of work 📦

1. **Read the code first, then ask.** Ask the owner only what the code cannot answer: scope, defaults, trade-offs. Write the
   answers down where they survive the session.
2. **Build it** as above.
3. **End with a soak.** Run the slow checks more than once and look at every changed screen in the deployed version. A test
   that fails now and then is a finding, not noise.
4. **Report**: 🚧 what needs the owner, what changed, 🔍 what you found, ⚠️ what you could not confirm.
