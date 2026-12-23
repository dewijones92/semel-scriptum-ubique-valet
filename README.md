# semel-scriptum-ubique-valet 📜

"Written once, it holds everywhere." The pull request rules my repositories share. Change a rule here and every
repository that uses it follows on its next pull request.

| Part | What it does |
|---|---|
| [`policy.json`](policy.json) | 🎚️ Who reviews, and which findings block a merge. **Change your mind here.** |
| [`working-rules.md`](working-rules.md) | 🤝 How agents build, test and hand in work. Each repository points here, and the reviewer judges by it |
| [`review/`](review/prompt.md) | 🔍 `review-pr <number>`: a fresh agent reads the change, fills in a form, and the form is posted on the pull request |
| [`lib/form.mjs`](lib/form.mjs) | 🧩 The one definition of that form. The reviewer has to fill it in, and the gate refuses anything else |
| [`gate/`](gate/action.yml) | 🚦 Reads the forms, applies the policy and sets the `AI review` status to ✅ or ❌ |
| [`quality/`](quality/action.yml) | 🔎 Checks the title, the description, and every tracked file (size, secrets, YAML, links) |
| [`default.json`](default.json) | ⬆️ The base Renovate settings |

## How a pull request gets its ✅

1. You push. The status says `❌ No review of abc1234 yet. Run: review-pr 12`.
2. Run that. Claude's work is reviewed by Opus 5.6 and Gemini's by Neon, both at medium effort. It takes a few minutes and
   stops itself after 8, so give the command 10. It prints what blocks.
3. Check each finding against the code. Fix it and push, or say why not (see below). A push needs a new review, which also
   says whether the earlier findings are now settled.
4. When nothing blocks, the status is ✅.

## The policy 🎚️

| The reviewer says | Level | What happens |
|---|---|---|
| critical | high | ❌ Always blocks, in every round |
| major | medium | ❌ Always blocks, in every round |
| minor | low | ❌ Blocks in the first review that can be read, normally round 1, and in any round that also brought high or medium. Otherwise 🙈 ignored |

Each review is a round. A finding keeps the round it arrived in, so a minor one from round 1 still has to be settled in
round 5. From round 2 on, the reviewer looks for new findings only in what changed since the last review.

A comment thread started by a person blocks until it is resolved. Threads from bots such as CodeRabbit never block: they
are worth reading, and nothing waits for them.

A pull request needs no review when every commit is written and signed by one of the bots in `exemptBots`. One from a fork
gets no status, because its token may not write one, so it cannot merge. Copy a good one to a branch of the repository first.

## Settling a finding ✅

Every finding has an id, such as `r1#2`: round 1, finding 2. The last word counts:

- **A later review** says it is settled, or that it is not.
- **A comment** by the owner or a collaborator gives the reason: `r1#2: not doing this, because …`. At least 10 characters.

`This review cannot be read` means the form was damaged or was made beside another review. Run
`review-pr <number> --again`: the new review counts from the last one that could be read, or covers the whole change, and
says whether that settles it. A form from an older version of these rules leaves no finding behind. Its review does not
count any more, and a new one covers the whole change.

GitHub starts no workflow when a thread is resolved. Any comment on the pull request makes the gate look again, and so does
`gh workflow run ai-review.yml -f pr=<number>`.

## What the review can and cannot do

- The reviewer **only reads**: the pull request, and the web for documentation and other public repositories. Opus can open
  pages. Neon only has web search. Neither can run code, so they miss faults that
  only show when the programs run. Test those yourself.
- It cannot read files outside the folder made for the review, so a pull request cannot trick it into posting a secret.
  Claude's `--restricted` sees to that for Opus, and deny rules for everything beside the folder do for Neon.
- 🚨 Text that tries to steer the reviewer, for example by asking for secrets, is reported as a critical finding, so it
  blocks. A model can still be fooled. Then the code under review could leave through a web address, but no other file.
- It is held to the form, the commit, the base branch and the model in the policy. A review of an older commit, against
  another base or by another model does not count.
- It is posted from the author's own account. The gate stops a forgotten or sloppy review, not someone who sets out to
  forge one.

## The command

It needs Node 20 or later, `git`, a signed-in `gh`, and a signed-in `claude` or `agy`:

```sh
git clone https://github.com/dewijones92/semel-scriptum-ubique-valet
node semel-scriptum-ubique-valet/review/main.mjs 12
```

Run it inside the project, or add `--repo owner/name`. It knows whether Claude or Antigravity started it. Anyone else says
`--with claude` or `--with gemini`. `--dry-run` prints the review and posts nothing.

It only reviews pull requests by the owner of the repository or by a bot in `exemptBots`. One by anybody else costs quota and
may hold text written to trick the reviewer, so the owner has to ask for it: `--any-author`.

## Using it in a repository 🧩

`.github/workflows/ai-review.yml`:

```yaml
name: AI review
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
  pull_request_review:
    types: [submitted, edited, dismissed]
  issue_comment:
    types: [created, edited, deleted]
  workflow_dispatch:
    inputs:
      pr:
        description: Pull request number to set the AI review status on
        required: true
permissions:
  contents: read
  pull-requests: read
  statuses: write
jobs:
  gate:
    uses: dewijones92/semel-scriptum-ubique-valet/.github/workflows/ai-review.yml@main
```

`.github/workflows/pr-quality.yml`:

```yaml
name: PR quality
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
permissions:
  contents: read
jobs:
  pr-quality:
    uses: dewijones92/semel-scriptum-ubique-valet/.github/workflows/pr-quality.yml@main
```

`renovate.json`: `"extends": ["github>dewijones92/semel-scriptum-ubique-valet"]`

Then:

1. Add a ruleset for the default branch: changes by pull request only, with the required checks `AI review`,
   `pr-quality / pr-quality` (plain `pr-quality` in this repository) and the repository's own tests. For `AI review`, choose
   GitHub Actions as the source, so that a status set by hand does not count.
2. Let its `CLAUDE.md` point at the shared rules, and hold only what is different or easy to get wrong there:

   ```md
   **First read [how we work](https://github.com/dewijones92/semel-scriptum-ubique-valet/blob/main/working-rules.md).** To print it:
   `gh api -H 'Accept: application/vnd.github.raw' repos/dewijones92/semel-scriptum-ubique-valet/contents/working-rules.md`
   ```
3. A file over 5 MB on purpose goes in `.github/pr-quality.json`: `{"bigOnPurpose": {"path/to/file": 10}}` (in MB).

## Checks

`npm ci && npm test`.
