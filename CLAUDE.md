# semel-scriptum-ubique-valet

The pull request rules shared by several repositories. Read `README.md` first.

- **This repository is public.** Nothing private, and no names of employers or customers, in files, commits or pull requests.
- **A push to `main` changes every repository that uses it, at once.** Changes come by pull request with the tests green.
- **When in doubt the gate blocks.** Text it cannot read counts as an open medium finding. Never turn a failed read into 👍.
- The policy's numbers and names live only in `policy.json`. The README describes them, so change both together.
- No code comments. Explain why in the commit message.
- Emojis are welcome everywhere, commits and pull requests included.

Tests: `npm ci && npm test`.
