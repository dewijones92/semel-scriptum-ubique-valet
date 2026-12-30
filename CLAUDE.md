# semel-scriptum-ubique-valet

The rules shared by several repositories. First read [how we work](working-rules.md), then the [README](README.md).

- **This repository is public.** Nothing private, and no names of employers or customers, in files, commits or pull requests.
- **A push to `main` changes every repository that uses it, at once.** Changes come by pull request with the tests green.
- **When in doubt the gate blocks.** A form it cannot read counts as an open medium finding. Never turn a failed read into ✅.
- The policy's numbers and names live only in `policy.json`, the forms only in `lib/form.mjs`, and how a claim is written only in
  `lib/evidence.mjs`. The README describes them, so change both together. A change to the form that old reviews do not fit needs a new `VERSION`.
- **Old copies start the newest `review/review.mjs` and call `run(args, commit)`.** A copy that hands over halfway through `--wait`
  calls `run(args, commit, { head, until })`: the commit it is about, and when the limit is over, as `Date.now()` counts.
  Keep that file, both calls and those names as they are, or every old copy breaks.
- **The release jobs of other repositories read the ending in plain words** with `plainWordsFrom(comments, number)` from `lib/judge.mjs`.
  Keep that name and its fields.
- **`settings/` only reads.** It never changes a setting, and what it could not read is ❓, never ✅.
- **A change to a prompt in `review/` shows, in its pull request, what the cases of [the exam](README.md#the-exam-does-the-reviewer-still-find-what-it-should-)
  that it is about gave before and after.** All cases run only when the model, the effort or most of a prompt changes: that is dear.
- **`weekly/` only prints.** What it tells may come from private repositories.
- Emojis are welcome everywhere, commits and pull requests included.

Tests: `npm ci && npm test`.
