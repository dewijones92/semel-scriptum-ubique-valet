# How we work 🤝

The rules for agents in all my repositories, so that no repository repeats them. Where a repository's own `CLAUDE.md` or
`AGENTS.md` says otherwise, that wins.

## Building 🔨

- **Never a second version of something.** Before you write code, look for the module that already does the job and extend it.
  Code that two modules need moves to a shared one. When you find two versions of one thing, merge them. The reviewer searches the
  project for this. What is apart on purpose is written down, with the reason.
- **The same thing looks and behaves the same everywhere.** When a change touches one place, check the places like it. Ask
  before you build an exception.
- **A bug fix starts with a test that fails.** Then make it pass.
- **Look at the screen** after a change to it. Green tests have hidden broken pages before.
- **Anything slow that a person starts shows itself**: what it is doing while it runs, then ✅ or ❌. Never silence.
- **Log what was decided and why**, and why nothing happened. Start those lines with `dewidebug` and leave them in.
- **Collect diagnostics from real devices, and check them before guessing.** Any app that runs on a phone, browser or other
  device away from the agent should give the person an easy way to record and send — or save and share, where the app has no
  server of its own — a problem report: recent `dewidebug` logs, app version, device and state facts, scrubbed of secrets and
  private data, and sent only when the person asks (or on a crash, where the repo allows it). Before guessing at a fault seen
  on a real device, read any diagnostic report already collected or ask for one; when fixing a fault or adding device-facing
  behaviour, make sure its `dewidebug` lines and state facts reach that report. If a device-facing app has no diagnostics path
  yet, propose adding one (sending to the owner's report box when the app has a server, or saving and sharing a file when it
  does not) rather than leaving future bugs blind.
- **No new code comments.** The why goes in the commit message, the pull request or a decision record.
- **Docs change with the code**, in the same pull request. A stale doc is worse than none.
- **A warning is either fixed or suppressed on its own line**, with the reason in the commit message.

## Pull requests 📬

- **Every change is one.** Nothing is pushed straight to the default branch.
- **Prefer fewer, bigger ones.** Each costs a build, a review and a deploy. Put related work into one, with a commit for each
  step. Start a separate one only for unrelated work, or for something urgent.
- **When several wait to go out, release them in sensible bundles**, not one at a time.
  - Together: small fixes, and changes that touch the same files.
  - Alone: what is risky or hard to undo, such as library updates, stored data, sign-in, big features, or anything that updates
    the machine it runs on. An urgent fix does not wait for a bundle.
  - Run the checks on the whole bundle before it goes in, and keep a merge commit for each change, so that one can be reverted
    alone. Say what is in each release.
- **One builds, another reviews.** Run `review-pr <number>` after you open it and after each push. Check each finding against
  the code, then fix it or say why not. The first review looks again and again until it finds nothing serious, so run it in the
  background and wait for its end before you push. With `--wait` it also waits for CI and then judges the claims, so an agent
  needs no loop of its own. [How that works](README.md).
- **It ends with plain words.** The last thing `review-pr` does is one comment that tells the owner what changed, as to a 13-year-old, and
  where to find it. The gate asks for it. Read it: it is how the owner follows the work. If it is wrong or unclear, `--explain` writes it again.
- **The reviewer leaves style to CI.** Line length, unused imports, function counts, formatting and other lint or detekt
  findings are CI's job — do not raise them as review findings. The review spends its rounds on behaviour and correctness
  that a build cannot see.
- **A chat or helper started only to run `review-pr` runs on medium effort, not high.** The command starts its own reviewer, at
  the effort in the policy, whatever the chat runs on.
- **Say what is true now, and let CI prove it**, where the repository has a `.github/evidence.json`. Write the claims when you
  open the pull request, and add the test or screenshot step that proves each one, if there is none yet. [How that works](README.md).
- **That proof is in proportion to the risk.** The cheapest proof that would really catch the mistake is the right one:
  - Docs, comments, renames, or dependencies and settings with no visible effect: `No evidence needed: <reason>`.
  - Small and obvious, such as a colour or a text: no new test. Give that same line when the diff shows it, or point at a test
    or screenshot that exists.
  - Logic: a unit test.
  - What a person sees or does that can go wrong in the running app, such as layout, gestures, playback or sign-in: a screenshot, or
    a test in a browser or on a device. Rather one more step in a test that exists than a new one. The picture shows the part that
    changed, scrolled into view, on the smallest screen the app supports. Look at it yourself before you ask for the review.
  - Only where a mistake is costly, such as lost data, money or security: more than one kind.
- **Screenshots and logs hold only test data.** In a public repository anyone can see them.
- **Leave builds, tests and linting to CI on a machine that is not meant for them**, such as the Raspberry Pi. Elsewhere, quick
  checks before a push are welcome. Then watch CI to its end, and fix a red run first.
- **Merge your own when every check is green**, unless the owner asked to see it first. Watch the deploy to its end too.
- **Never weaken a gate to get past it.** Rulesets and required checks are the owner's to change. If a check is stuck or
  broken, say so and stop there.

## A batch of work 📦

1. **Read the code first, then ask.** Ask the owner only what the code cannot answer: scope, defaults, trade-offs. When a
   device-facing app has no diagnostics collection yet, ask whether to add it too. Write the answers down where they survive
   the session.
2. **Build it** as above.
3. **End with a soak.** Run the slow checks more than once and look at every changed screen in the deployed version. A test
   that fails now and then is a finding, not noise.
4. **Report**: 🚧 what needs the owner, what changed, 🔍 what you found, ⚠️ what you could not confirm.
