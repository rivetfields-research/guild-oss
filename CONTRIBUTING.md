# Contributing to Guild

Thanks for helping. Bug reports, fixes and new provider support are all welcome.

## Before you start

- For a bug, open an issue with steps to reproduce it, what you expected, and your OS and Guild version.
- For a bigger change, open an issue first so we can agree on the approach before you build it.

## Set up

You need Node 24.16+ or 26.1+ and pnpm 12.

```bash
pnpm install
pnpm build
```

Run the desktop app from source:

```bash
cd apps/guild-electron
npm ci
npm start
```

## Tests

- Engine and UI: `node scripts/run-vitest.mjs run <path>`
- Desktop app: `node --test` in `apps/guild-electron`

Add or update tests for what you change. A pull request should pass the tests it touches.

## Pull requests

- Keep each pull request to one change, and explain what it changes for the person using Guild.
- Don't commit keys, tokens or personal data. Use obviously fake values in tests (for example `sk-test-fixture`).
- By sending a pull request, you agree that your contribution is licensed under the MIT license in [LICENSE](LICENSE).

## Code of conduct

Be respectful. We'll remove comments, issues or pull requests that harass anyone.
