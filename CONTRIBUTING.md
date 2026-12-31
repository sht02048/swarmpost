# Contributing

Read [`AGENTS.md`](AGENTS.md) for the working rules. Pull requests target `main`.

## Structure

swarmpost is one npm package, ESM only.

| Path                    | Content                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `src/<module>`          | The code, one folder per module, with its tests next to it. `AGENTS.md` lists them |
| `src/contract`          | The public contract, which other programs import as `swarmpost/contract`           |
| `src/cli`               | The `swarmpost` command                                                            |
| `scripts`               | Checks that run in the pre-commit hook and CI                                      |
| `docs/adr`              | Architecture decision records                                                      |
| `.agents/skills`        | Skills for coding agents, copied from `mattpocock/skills`                          |
| `.agents/pr-gates.json` | The independent review that every pull request goes through                        |

[`GLOSSARY.md`](GLOSSARY.md) defines the words, and [`CODING_STANDARDS.md`](CODING_STANDARDS.md) has the rules that the review reads.

## Getting started

You need Node 24 and the pnpm version set in the `packageManager` field of `package.json`. The package itself runs on Node 24 or later.

```sh
nvm use
pnpm install   # also installs the lefthook pre-commit hook
```

Run `pnpm install` in every new worktree before you commit.

Node runs the TypeScript source without a build:

```sh
node src/cli/main.ts --help
```

## Commands

| Command                | What it does                                                        |
| ---------------------- | ------------------------------------------------------------------- |
| `pnpm test`            | Runs Vitest                                                         |
| `pnpm lint`            | Runs oxlint in type-aware mode; warnings fail                       |
| `pnpm typecheck`       | Type-checks the source, the tests, and the scripts                  |
| `pnpm format`          | Formats with oxfmt                                                  |
| `pnpm format:check`    | Checks formatting                                                   |
| `pnpm check:file-size` | Fails when a code file is over 5,000 tokens (bytes / 4, rounded up) |
| `pnpm build`           | Compiles `src` without the tests into `dist`                        |

## Skills

`skills-lock.json` records the source repository, commit, path, and hash of each skill. To move to a newer version, name the commit you want:

```sh
pnpm dlx skills add 'mattpocock/skills#<commit>' --skill pr tdd --agent universal --copy
```

## Checks

The pre-commit hook stops when `node_modules` is missing. Otherwise it runs lint, format check, typecheck, and the file size check in parallel.

CI (GitHub Actions) runs on pull requests and on pushes to `main`: typecheck → lint → format check → file size → test → build. The `check` job waits for every other job and fails if any of them failed, was cancelled, or was skipped. `check` is the status check that `main` requires, so do not rename it. When you add a job, add it to the `needs` of `check` and to the results that `check` tests.
