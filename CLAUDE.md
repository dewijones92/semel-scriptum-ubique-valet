# semel-scriptum-ubique-valet

The pull request rules shared by several repositories. Read `README.md` first.

- **This repository is public.** Nothing private, and no names of employers or customers, in files, commits or pull requests.
- **A push to `main` changes every repository that uses it, at once.** Changes come by pull request with the tests green.
- **When in doubt the gate blocks.** A form it cannot read counts as an open medium finding. Never turn a failed read into ✅.
- The policy's numbers and names live only in `policy.json`, and the form only in `lib/form.mjs`. The README describes them,
  so change both together. A change to the form that old reviews do not fit needs a new `VERSION`.
- No code comments. Explain why in the commit message.
- Emojis are welcome everywhere, commits and pull requests included.

Tests: `npm ci && npm test`.
