# semel-scriptum-ubique-valet 📜

"Written once, it holds everywhere." The pull request rules my repositories share. Change a rule here and every
repository that uses it follows on its next pull request.

| Part | What it does |
|---|---|
| [`policy.json`](policy.json) | 🎚️ Who reviews, and which findings block a merge. **Change your mind here.** |
| [`working-rules.md`](working-rules.md) | 🤝 How agents build, test and hand in work. Each repository points here, and the reviewer judges by it |
| [`review/`](review/prompt.md) | 🔍 `review-pr <number>`: a fresh agent reads the change, fills in a form, and the form is posted on the pull request |
| [`evidence/`](evidence/action.yml) | 📸 Uploads the files from CI that show a change works. The reviewer then [judges them](review/evidence.md) |
| [`lib/form.mjs`](lib/form.mjs) | 🧩 The one definition of the forms. The reviewer has to fill them in, and the gate refuses anything else |
| [`gate/`](gate/action.yml) | 🚦 Reads the forms, applies the policy and sets the `AI review` status to ✅ or ❌ |
| [`settings/`](settings/check.mjs) | 🧭 Compares a repository's GitHub settings with these rules, and says what differs. It never changes one |
| [`quality/`](quality/action.yml) | 🔎 Checks the title, the description, and every tracked file (size, secrets, YAML, links) |
| [`default.json`](default.json) | ⬆️ The base Renovate settings |

## How a pull request gets its ✅

1. You push. The status says `❌ No review of abc1234 yet. Run: review-pr 12`.
2. Run that. Claude's work is reviewed by Opus 5.6 and Gemini's by Neon, both at medium effort. One look takes a few minutes and
   stops itself after 8. The first review of a pull request takes several looks (see below), and the ending comes after the last
   one, so run it in the background. It prints what blocks. A look that took too long is tried once more, and so is a slow `git`.
3. Check each finding against the code. Fix it and push, or say why not (see below). A push needs a new review, which also
   says whether the earlier findings are now settled. [Only a merge of the base branch](#a-merge-of-the-base-branch-keeps-the-review-) does not.
4. Where evidence is switched on, run the same command once more when CI is done. It judges the claims (see below).
5. When nothing blocks any more, it writes [the ending in plain words](#the-ending-in-plain-words-). Then the status is ✅.

`review-pr` always does whatever is next, and the status always says what that is.

### One command from the push to the end ⏳

`review-pr 12 --wait` does steps 2 to 5 in one go. **Agents: run this in the background after each push**, and write no loop of your own.
After the code review it looks at CI once a minute, judges the claims when CI is done, and writes the ending last. It never pushes and
never merges.

It stops, and says why, when a new commit is pushed, the pull request is closed or merged, or the limit is over (`wait.maxMinutes` in
[`policy.json`](policy.json)). It also stops when something blocks: it looks for that before and after the wait, not during it. And
it stops when CI has not started after `wait.startMinutes`, as with a conflict. When a job of CI ended red it says which one, also at the limit, and
still judges what CI made. It does not wait for a run that waits for an approval, but it names it. When the claims were edited
meanwhile it looks at those first. When `review-pr` itself got a new version, that one goes on, also halfway through a first review.
Where evidence is not switched on it waits for CI all the same.

It writes no ending while CI is red, because the fix needs a new one. When a job that ran again turned CI green, run `review-pr 12` once more.

### The first review looks until it finds nothing serious 🔁

One look misses things, and each fault found later costs a push, a build and another review. So the first review looks at the
whole change again after every look that found something critical or major, and ends when a look brings only minor findings or none.

- At most 5 looks (`firstReview.maxLooks` in [`policy.json`](policy.json)). When even the last one found something serious, it says so.
- Each look is posted at once, as a round of its own. If the command is stopped halfway, nothing is lost: run it again and it goes on.
  When `review-pr` itself gets a new version meanwhile, that one does the next look and goes on.
- Wait for the end before you fix and push. A push ends the first review, and later reviews look once, at what changed.

### A merge of the base branch keeps the review 🔀

A push needs a new review, with one exception: when the branch only took in its base branch since a commit that was reviewed. Then that review goes
on counting, with the claims that were proven and the ending. The status says so: `carried over from abc1234`. That is the commit that was read;
nobody read the newer one. What was open stays open, a claim that was not proven is judged on the new commit, and CI runs in full as always.

The gate proves it with git each time, and no AI. All of this has to be true for every commit since the reviewed one:

- It is a merge of exactly two: first the branch itself, then a commit that the base branch once pointed to. A commit from inside another branch
  does not count, even when that branch is merged by now.
- Git's own merge gives exactly the same files. By hand somebody may only put right a plain Markdown file under `docs/` in which git itself had a
  clash, and never one that tells agents what to do: a `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`, or anything whose name or folder begins with a dot. The limits are in `mergesOfTheBase` in [`policy.json`](policy.json).
- The settings for merging in the repository (`.gitattributes`) do not count, because the change itself could have brought them.

When anything else is different, or git fails, the push needs a review. What this cannot see: a merge without a clash in which the base branch
changed the meaning of something that this change uses. CI has to find that. To have it looked at all the same: `review-pr 12 --again`.
That is a new review, of the new commit. So the claims are judged and the ending is written once more, for that commit.
When the gate could not reach the repository, `gh workflow run ai-review.yml -f pr=12` makes it look again.

### Things that are built twice ♻️

Beside the very first look, a second reviewer gets [one question](review/twice.md): does this change build something that the project has
already? It searches the whole project, and has to name both places. What it finds is in the same round and under the same rules, marked ♻️.
When the other look has it too, it is listed once. Is it apart on purpose? Say why in a comment, or better, in the project's documents.

It looks once for each pull request, and only when the change adds at least `twice.fromAddedLines` lines of code
([`policy.json`](policy.json)), not counting tests, documents and settings. When it fails, the review goes on without it and says so.
The main review ([`review/prompt.md`](review/prompt.md)) also checks on purpose for copied logic and parallel versions of existing
shared helpers or seams on every round, so smaller changes and later pushes are covered too.

## The ending in plain words 🎉

Changes come faster than a person can follow. So the last thing every pull request gets is one comment that tells its owner, as to a clever
13-year-old, what it was before, what it is now, why, when people get it, and where to find it, step by step.
**Without it there is no ✅.**

- `review-pr` writes it by itself, as its last step, when nothing else is left to deal with. The reviewer of the policy writes it, with
  [its own instructions](review/plain-words.md) and gets everything at once: the description, the judged claims, the change, and the
  texts on the pages and buttons near it. What does not fit in `words.maxCharacters` ([`policy.json`](policy.json)) is cut, and it is told so.
  Claude has no tools for this, and spends less effort on it than on a review (`words.effort`).
- **Names of buttons and pages are looked up.** What stands between “ and ” must be there letter for letter: in the project's texts at that
  commit (Android's `res/values`, and web, Dart, Python and shell code), or in what the change adds or takes away. If it is not, the reviewer is told which texts come near and gets its one more try.
- **Help it to know the way.** A project can have a file `.github/plain-words.md` on its default branch, of at most a page: which main pages
  there are, how to get to the settings, and when a merged change reaches people. Without it, the ending says that it comes after the merge.
- It is not a review. It settles no finding and hides none, and nothing in it is read as an answer.
- It counts for one commit and one base branch. A push needs a new one, but for [a merge of the base branch](#a-merge-of-the-base-branch-keeps-the-review-). It is posted as a new comment, so that it is always the last one, and only
  then the older one is taken away. A comment that `review-pr` did not write is never touched. Other words in the description do not
  matter. If the comment is deleted, the next run posts a new one.
- **Not good enough?** `review-pr 12 --explain` writes it again.
- **Merged before this rule?** The same command writes one for a merged pull request. It tells the change as it was merged, against its base
  branch of that moment. It sets no status, and it is no review.
- Each ending also classifies the change once with a `category` (`words.categories` in [`policy.json`](policy.json): `feature`, `fix`,
  `improvement`, or `internal`) and an `impact` (`words.impacts`: `major` or `minor`), shown at the top of the comment so news lists can
  filter by them.
- When people will notice nothing, it says that in place of the steps.
- Everybody can read it, so the usual web addresses, mail addresses, addresses of machines and numbers of findings are refused. After two
  refusals the command shows the text and the reason, and posts nothing. Run it again.
- When it cannot be written or posted, the review stays, the command ends with an error, and the next run does only this.
- The bots in `exemptBots` need none.

For programs: `plainWordsFrom(comments, number)` in [`lib/judge.mjs`](lib/judge.mjs) takes the comments that GitHub's REST API gives for a
pull request, and returns the newest ending as fields (including `category` and `impact`, or `null` for each on endings written before
those fields existed), or `null` when there is none, as with one merged before this rule
for which nobody ran `--explain`.

This rule came later than the others. On that day, a pull request that was ✅ already turns ❌ at its next push, comment or edit, until
`review-pr` has run once more.

## Evidence that it works 📸

The agents that write a change often cannot build or run it. So the agent **claims**, GitHub Actions **proves**, the reviewer
**judges** and the gate **blocks**. A repository switches this on. In one that has not, nothing on this page about evidence applies.

**1. Claim.** The description of the pull request has this section, with one line for each thing that is true now:

```md
## 📸 Evidence

- stays-locked (test "swiping does nothing while locked"): Swiping up or down does not change the video
- badge-shows (screenshot): The lock badge shows at the top left of the player while it is locked
- restart (log): The queue still holds three videos after a restart
```

That is an id in small letters, digits and dashes, the kind of proof, and what should be true, in 10 to 300 characters. When the
diff already shows it, the section holds one line instead: `No evidence needed: only the colour of a button changes`.

The proof has to be [in proportion to the risk](working-rules.md): the cheapest one that would really catch the mistake. A colour
needs no new test, logic needs a unit test, and only what can go wrong in the running app needs a picture or a test on a device.
The reviewer says when there is too little, and may not ask for too much.

**2. Prove.** CI holds the proof for each claim:

| Kind | Where it comes from | Extra work for one more claim |
|---|---|---|
| `test` | The test with those words in its name, in the JUnit reports that CI writes anyway | None. Any test that runs will do |
| `screenshot` | `badge-shows.png` or `.jpg`: the id of the claim | One line in a test that already has the screen open |
| `log` | `restart.txt` or `.json`: the id of the claim | One line that writes it |

A failed job may hold proof too. Files that no claim names are ignored, so a test can go on making its picture for ever.
⚠️ In a public repository anyone can see these files. They hold only test data: no real names, accounts, addresses or keys.

**3. Judge.** The code review sees the claims, and says when one is missing or too vague. When CI is done, run `review-pr`
again. The same reviewer then opens each file and says whether it shows the claim. A green tick alone proves nothing. Nor does a
picture with a visible fault in it, such as text that runs out of its button, even when the claim is about something else. Without
`--wait` the command never waits: if CI is still running, or made nothing for a claim, it says so and stops.

Every job counts. When a test ran in two jobs, or in two legs of a matrix, the reviewer sees both results, so a pass in one
cannot hide a failure in the other. Running a job again replaces only what that job made before, and only when it makes evidence
again. One that makes none leaves the older file counting, and is normally red itself.

**4. Block.** A claim that is not proven always blocks, and no comment can settle it. Fix the code or the test and push, or run
the CI job again: `review-pr` judges the new file. Or correct the claim.

The review and the judgement count only for the commit, the base branch and the claims they saw, but for [a merge of the base branch](#a-merge-of-the-base-branch-keeps-the-review-). Other words in the description
can change freely.

**A proven claim stays proven.** Each claim keeps the newest verdict on exactly its own line: id, kind, test and words. So after
you correct one claim, only that one is judged again. A claim is also judged again when a job that made one of its files ran again
and made evidence, because a pass can become a failure. When there is no file for the claim in it, the claim is not proven any more.
A claim that was proven before a merge of the base branch is not judged again from the files of the newer commit.
The posted table shows what was judged this time, and says how many were proven before.

**When only the claims changed, only the claims are looked at.** The commit is the same and its code was reviewed, so the next round
says whether the claims are the right ones now, and judges the open findings. It sees the claims before and after, and how each was
judged. Taking a claim away or making it weaker because it could not be proven is a finding. A first review that is not finished
goes on over the whole change, and `--again` always reviews the code.

The files come only from runs of this repository, not of a fork, for exactly the newest commit. The limits are under
`evidence` in [`policy.json`](policy.json). There is no video, because the reviewer cannot watch one.

## The policy 🎚️

| The reviewer says | Level | What happens |
|---|---|---|
| critical | high | ❌ Always blocks, in every round |
| major | medium | ❌ Always blocks, in every round |
| minor | low | ❌ Blocks in the first round that can be read, normally round 1, and in any round that also brought high or medium. Otherwise 🙈 ignored, also in a later look of the first review |

Each review is a round. A finding keeps the round it arrived in, so a minor one from round 1 still has to be settled in
round 5. From round 2 on, the reviewer looks for new findings only in what changed since the last review. The extra looks of
the first review are rounds too, and they cover the whole change.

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
- It is held to the form, the commit, the base branch, the model in the policy and the version of this tool. A review of an
  older commit (but for a merge of the base branch), against another base, by another model or by an old copy does not count.
- 📸 The judgement of the evidence is only as good as the files. The app's own code makes them, so the reviewer also reads how.
- It is posted from the author's own account. The gate stops a forgotten or sloppy review and an old copy of the tool, not
  someone who sets out to forge one: a form can be made by hand, with any version in it.

## The command

It needs Node 20 or later, `git`, `timeout` (coreutils), `flock` (util-linux 2.34 or later), a signed-in `gh`, and a signed-in `claude` or `agy`:

```sh
git clone https://github.com/dewijones92/semel-scriptum-ubique-valet
node semel-scriptum-ubique-valet/review/main.mjs 12
```

**That is the one way to run it, and any copy will do.** The copy only starts the newest version on `main`. If it is not exactly
that one itself, it gets that version into `~/.cache/review-pr/` and runs it from there. It never changes the folder it was
started from. When it cannot find out what the newest version is, it stops and reviews nothing.

It keeps one copy of each project in `~/.cache/review-pr/repositories/`, and only fetches what is new into it. Each step takes its files
from there, always for exactly the commit that GitHub names. It is tidied now and then, but never while
another review uses it, and made anew when it is damaged. You may delete
that folder when nothing runs. For every step it says how many turns, tokens and seconds it took.

The gate checks this too, because a copy from before this rule cannot. Every form names the version that made it, and only
counts if that was the newest on `main` when it was posted. One that was running while `main` moved has 15 minutes more
(`overlapMinutes` in the policy). A review that counted goes on counting when `main` moves later. One that does not count says so
in the status, and only a new review helps, not a comment. What it found still has to be settled.

To try a change to this tool itself: `review/main.mjs 12 --local --dry-run`, also with `--explain`. A local copy never posts.

Run it inside the project, or add `--repo owner/name`. It knows whether Claude or Antigravity started it. Anyone else says
`--with claude` or `--with gemini`. `--dry-run` prints the review and posts nothing.

It only reviews pull requests by the owner of the repository or by a bot in `exemptBots`. One by anybody else costs quota and
may hold text written to trick the reviewer, so the owner has to ask for it: `--any-author`.

## Do the settings still follow the rules? 🧭

The files are shared, but GitHub's settings are set by hand in each repository, so they drift. The expected ones are under
`repository` in [`policy.json`](policy.json). This compares a repository with them:

```sh
review-pr --settings                     # the repository you are in
review-pr --settings --repo owner/name
review-pr --settings --all               # every repository of the owner that uses these workflows
```

`review-pr` is `node semel-scriptum-ubique-valet/review/main.mjs`. Every review also runs this beside it, and prints the answer
after its own. It blocks nothing, is not part of the review that is posted, and a review waits at most 3 seconds for it.

| Mark | Meaning |
|---|---|
| ❌ | Not as in the rules, with how to fix it |
| ❓ | Could not check, because GitHub refused, is offline or shows it only to an admin. That is not the same as fine |
| 💡 | Optional, such as evidence |
| 🙂 | Different on purpose, with the reason |

It ends with exit code 1 when there is a ❌ or a ❓. **It only reads.** The owner changes the settings, or says yes first.

It runs where you are signed in, not in a workflow: GitHub shows these settings only to an admin, and a workflow's token is none.

**Different on purpose?** Say why in `.github/settings-exceptions.json` on the default branch, with the word in front of the colon
and a reason of at least 10 characters:

```json
{ "renovate": "Dependabot does this here, see our decision record" }
```

## Using it in a repository 🧩

🙋 **Agents: ask the owner first**, in one short question, before you give a new repository this set-up, and before you add or change
a ruleset. A yes for one repository is not a yes for the next.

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

1. Add an active ruleset for the default branch:
   - Changes by pull request only, no deletion and no force push. Nobody on the bypass list, the owner included.
   - Required checks: `AI review`, `pr-quality / pr-quality` (plain `pr-quality` in this repository) and at least one of the
     repository's own tests.
   - For `AI review` and `pr-quality`, choose GitHub Actions as the source, so that a status set by hand does not count.
2. In the settings, turn on:
   - Secret scanning and push protection, which stops a push that holds a key.
   - Vulnerability alerts, which GitHub calls Dependabot alerts. The security updates in [`default.json`](default.json) start from them.
   - Automatically delete head branches, so that a branch goes when its pull request is merged.
3. Let its `CLAUDE.md` point at the shared rules, and hold only what is different or easy to get wrong there:

   ```md
   **First read [how we work](https://github.com/dewijones92/semel-scriptum-ubique-valet/blob/main/working-rules.md).** To print it:
   `gh api -H 'Accept: application/vnd.github.raw' repos/dewijones92/semel-scriptum-ubique-valet/contents/working-rules.md`
   ```
4. To ask for evidence, see below.
5. A file over 5 MB on purpose goes in `.github/pr-quality.json`: `{"bigOnPurpose": {"path/to/file": 10}}` (in MB).
6. Run `review-pr --settings`. It says what was forgotten.

### Asking for evidence 📸

1. Add `.github/evidence.json` holding `{}`. The file is the switch, and nothing in it is read. It counts from the moment it is
   in the base branch, so no pull request can switch it off for itself. One that is open already is asked at its next event.
2. Add the shared step to the end of a CI job that runs on pull requests, as below. For most apps the unit tests are enough to
   begin with.
3. Add the section `## 📸 Evidence` to the pull request template, as [here](.github/PULL_REQUEST_TEMPLATE.md).

**Unit tests.** Once, in the job that runs them, name the folder with the JUnit reports. Then every test can be pointed at:

```yaml
      - run: ./gradlew testDebugUnitTest
      - uses: dewijones92/semel-scriptum-ubique-valet/evidence@main
        if: ${{ !cancelled() }}
        with:
          reports: app/build/test-results
```

Patterns work too: `reports: '**/build/test-results'` finds that folder in every module. `*` is any part of one name, and `**` is any
number of folders. Keep the quotes, because YAML reads a bare `*` as something else. For more than one, use `reports: |` with one on
each line. `node_modules` and `.git` are never searched.

Gradle writes the reports by itself. Vitest does with `--reporter=default --reporter=junit --outputFile.junit=reports/unit.xml`.

**Pictures and logs** go in a folder called `evidence`, which is kept out of git. A JUnit report in there counts too.

With Playwright, in a test: `await page.screenshot({ path: 'evidence/badge-shows.png' })`. And in the job:

```yaml
      - run: npx playwright test --reporter=list,junit
        env:
          PLAYWRIGHT_JUNIT_OUTPUT_FILE: evidence/browser.xml
      - uses: dewijones92/semel-scriptum-ubique-valet/evidence@main
        if: ${{ !cancelled() }}
```

With an Android emulator, in a test, where `device` is a `UiDevice`:

```kotlin
device.executeShellCommand("mkdir -p /sdcard/evidence")
device.executeShellCommand("screencap -p /sdcard/evidence/badge-shows.png")
```

And in the job. The pictures are fetched before the emulator stops, also when a test failed:

```yaml
      - uses: reactivecircus/android-emulator-runner@v2
        with:
          api-level: 35
          script: ./gradlew connectedDebugAndroidTest; result=$?; adb pull /sdcard/evidence .; exit $result
      - uses: dewijones92/semel-scriptum-ubique-valet/evidence@main
        if: ${{ !cancelled() }}
        with:
          reports: app/build/outputs/androidTest-results
```

Pictures and logs in another folder: `folder: app/evidence`. The step refuses a wrong name, type or size, and says why.

## The exam: does the reviewer still find what it should? 🎓

[`exam/cases.json`](exam/cases.json) names old public changes of which we know what is wrong with them: faults that a person met later although
the review had passed the change, faults that a later review or clean-up found, faults that are planted, and sound changes where nothing should
be found. A case only points at the change (repository and commit) and says where the fault is and which words a finding about it must
have. A planted fault is one small edit of the code as it was.

```sh
node exam/main.mjs --with claude                       # all cases, once
node exam/main.mjs --with claude the-unlock-corner --runs 3
```

It gives the reviewer the same folder and the same instructions as a first review, from **your own copy** of this repository, and prints what was
✅ caught, ❔ near (the right place or the right words but not both: look at it yourself), ❌ missed, and 🚨 a false alarm (something that would
block a sound change), with the turns, tokens and seconds. Everything that was said about a case is printed as soon as that case is done. It posts nothing.

- 💸 **It never starts by itself**: not for a pull request, not in CI, and on no timer. Somebody runs it by hand. All ten cases once took 299 turns,
  4.3 million tokens in (77% of them from the cache), 75,000 out, and 17 minutes, one after the other
  ([the first run](exam/results.md)). That is about as much as three looks at a real pull request. Name the cases that a change is about, and only those run.
- **When `review/prompt.md`, `twice.md` or `evidence.md` changes, run the cases that the change is about**, with the old text and with the new, and
  show both results in that pull request. Run all cases only when the model, the effort or most of a prompt changes. When nothing changed since the last run in [`exam/results.md`](exam/results.md), that one is the old one.
- **A model does not give the same answer twice.** One run shows whether something broke. To say that a new text is
  better or worse, run the cases that it is about 3 times with each text. Do not believe a difference of one.
- **✅ caught is a program's guess** from the file and the words. Read what was found before you believe it, and make the words of a case narrower when they fit another fault.
- A finding that is no part of the fault is not a false alarm in a change that has one: it may well be right. Read what was said.
- The reviewer can open pages, so it could find the later repair of a public change. Nothing tells it that this is an exam. When an answer knows
  more than the change shows, do not count it.
- A new case needs a public commit on the default branch, a sentence on what is wrong, and no private word: nothing from a report, only
  the change that brought the fault.

## One page about the week 🗓️

`node weekly/main.mjs --with claude` reads the [endings](#the-ending-in-plain-words-) of everything that was merged in the last 7 days (`--days` for
another number) in all repositories of the owner that use these rules, and makes one short page of them: the best things to try on
top, then each project, then the small and invisible work in one line. One short run of the model without tools, with the effort of an ending: the first one took 19,000 tokens in and 2,400 out. Once a week is enough.

🚨 **It only prints.** Some of the repositories may be private, so never post the page on GitHub or put it into a public repository. Names
between quotes and addresses are checked as in the endings, and a line that fails is left out. What has no ending is only counted, or told when its title says plainly enough what it
is. When the model cannot be asked, the titles stand there instead.

## Checks

`npm ci && npm test`.
