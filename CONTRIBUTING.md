# Contributing

Thanks for helping improve the Rokku CLI.

## Layout

- `bin/rokku.mjs`: the entry point and `rokku help`.
- `lib/`: the API client, login and config (`core.mjs`), source push/pull (`source.mjs`), the MCP server (`mcp.mjs`), and one file per command group in `lib/commands/`.
- `skills/rokku/`: the Claude Code skill. `agents/AGENTS.md`: the Codex instructions.
- `test/`: tests against a fake Rokku API.

## Run the tests

```bash
npm test
```

The tests run against a fake Rokku API and a fake creation backend. They need no account and no network. CI runs them on Node 20.11, 22 and 24.

## Try it against the test environment

The CLI talks to production by default. To use the Rokku test environment instead:

```bash
rokku login --api https://test-api.rokku.ai
```

`ROKKU_API` overrides the API for a single command. An existing login keeps the API it was made with.

## API routes

The CLI only calls routes listed in `lib/routes.generated.mjs`, which is generated from Rokku's public OpenAPI document. `npm test` fails if the code names a route that isn't in the list. When the API changes, regenerate it:

```bash
npm run gen:routes -- path/to/public.json && npm test
```

## Pull requests

- Keep each pull request small, and say what it changes and why.
- Text that coding agents read (the skill, `agents/AGENTS.md`, MCP tool descriptions) is English only. Keep it short.
- Secrets never go in command arguments, logs or URLs.
- `npm test` must pass.

## Releases

The package is [rokku-cli on npm](https://www.npmjs.com/package/rokku-cli). Releases are automatic. `.github/workflows/release.yml` runs on every push to master that changes what ships in the npm package (`bin/`, `lib/`, `skills/`, `agents/`, `package.json`, `README.md`, `LICENSE`). It checks that npm still trusts it, runs the tests, bumps the patch version, pushes a `release: vX.Y.Z` commit and tag to master, and publishes to npm with provenance.

- Merge without releasing: put `[skip release]` in the pull request title (or the commit message).
- Minor or major release: Actions > Release > Run workflow, and pick the bump.
- Don't change `version` in `package.json` by hand, and don't publish from a laptop. After a release, `git pull` picks up the bot's `release: vX.Y.Z` commit.
- A change to `README.md` alone also releases, since the README is the npm page. Merging several pull requests as one release: put `[skip release]` in all but the last.
- If a release fails, the Actions run says why; nothing reaches npm unless every check passed.

Publishing uses npm Trusted Publishing (GitHub OIDC), so no npm token is stored: on npmjs.com, `rokku-cli` > Settings > Trusted Publisher names this repository and `release.yml`, so the file must keep that name. Every Monday the workflow only checks that npm still trusts it.
