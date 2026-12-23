# semel-scriptum-ubique-valet 📜

"Written once, it holds everywhere." The pull request rules my repositories share. Change a rule here and every
repository that uses it follows on its next pull request.

| Part | What it does |
|---|---|
| [`policy.json`](policy.json) | 🎚️ Which review feedback blocks a merge. **Change your mind here.** |
| [`gate/`](gate/action.yml) | 🐰 Reads CodeRabbit's review, applies the policy and sets the `AI review` status to ✅ or ❌ (GitHub refuses 👍 and 👎 in a status; the run's page has them) |
| [`quality/`](quality/action.yml) | 🔎 Checks the title, the description, and every tracked file (size, secrets, YAML, links) |
| [`default.json`](default.json) | ⬆️ The base Renovate settings |

CodeRabbit's own settings are in [dewijones92/coderabbit](https://github.com/dewijones92/coderabbit), because CodeRabbit only
looks for shared settings in a repository with that name.

## The policy 🎚️

| CodeRabbit says | Level | What happens |
|---|---|---|
| Critical | high | 👎 Always blocks, in every round |
| Major | medium | 👎 Always blocks, in every round |
| Minor, Trivial | low | 👎 Blocks in round 1, and in any round that also brought high or medium. Otherwise 🙈 ignored |

A round is one full CodeRabbit review that found something. Feedback keeps the round it arrived in, so low feedback from round 1 still has
to be settled in round 5. A severity the gate does not know counts as medium. A comment thread started by a person blocks
until it is resolved.

CodeRabbit must also have reviewed the newest commit. Two kinds of pull request are let through without a review:

- 🤖 every commit is written, committed and signed by one of the bots in `exemptBots`;
- 📦 every changed file is one CodeRabbit is told to skip, such as a lockfile, and no earlier feedback is open.

A pull request from a fork gets no status, because its token may not write one, so it cannot merge. Copy a good one to a
branch of the repository first.

## Settling feedback ✅

- **A thread:** fix it, or reply with the reason for not fixing it. Then resolve the thread.
- **A finding with no thread:** CodeRabbit writes its architecture findings, and some of its comments, only in the text of
  the review. Settle one with a comment on the pull request, by its id: `r1#2: fixed in abc1234`, or `r1#2: not doing this,
  because …`. The reason must be at least 10 characters. Only the repository's owner and collaborators can settle one.
- **`This gate could not read …`:** CodeRabbit changed how it writes reviews. Read the review, settle the finding the same
  way, and fix the gate.

The run's summary page lists every finding, its id and what is left.

GitHub starts no workflow when a thread is resolved. Any comment on the pull request makes the gate look again, and so does
`gh workflow run ai-review.yml -f pr=<number>`.

## Using it in a repository 🧩

`.github/workflows/ai-review.yml`:

```yaml
name: AI review
on:
  pull_request:
    types: [opened, edited, synchronize, reopened, ready_for_review]
  pull_request_review:
    types: [submitted]
  issue_comment:
    types: [created, edited, deleted]
  check_run:
    types: [created, completed]
  workflow_dispatch:
    inputs:
      pr:
        description: Pull request number to set the AI review status on
        required: true
permissions:
  contents: read
  pull-requests: read
  checks: read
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

`.coderabbit.yaml`, only if the repository needs settings of its own: start it with `inheritance: true`.

Then:

1. Install the CodeRabbit app on the repository.
2. Add a ruleset for the default branch: changes by pull request only, with the required checks `AI review`,
   `pr-quality / pr-quality` (plain `pr-quality` in this repository) and the repository's own tests. Leave "Require conversation resolution" off, because it would
   block on the low feedback this policy ignores.
3. A file over 5 MB on purpose goes in `.github/pr-quality.json`: `{"bigOnPurpose": {"path/to/file": 10}}` (in MB).

CodeRabbit reviews a repository with fewer than 10 stars only when asked: comment `@coderabbitai review` on the pull request,
and again after each push.

## Checks

`npm ci && npm test`. The gate's tests include a real CodeRabbit review, so a change in how the gate reads one shows up here.
