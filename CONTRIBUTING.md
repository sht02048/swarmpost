# Contributing

Read [`AGENTS.md`](AGENTS.md) for the working rules. Pull requests target `main`.

## Structure

swarmpost is one npm package, ESM only.

| Path                    | Content                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `src/<module>`          | The code, one folder per module, with its tests next to it. `AGENTS.md` lists them |
| `src/contract`          | The public contract, which other programs import as `swarmpost/contract`           |
| `src/cli`               | The `swarmpost` command                                                            |
| `prompts`               | The common rules and the lead's soul, which go into the system prompts             |
| `test`                  | The fake `claude` and the harness that runs `swarmpost` as an operator would       |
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

## How a team runs

```text
swarmpost start
├── supervisor-main (detached; holds state/supervisor.lock while it lives)
│   └── claude -p (the supervisor ends it with every process it started)
└── caffeinate -w <supervisor pid>
```

A team folder has these parts:

| Path                   | Content                                                                           |
| ---------------------- | --------------------------------------------------------------------------------- |
| `team.json`, `spec.md` | What `new` was given. They do not change                                          |
| `shared`               | `PLAN.md`, which the lead writes, and `attachments`, which every agent can write  |
| `agents/<name>`        | The agent's work folder and temp folder                                           |
| `logs`                 | The supervisor's log, and each agent's exact input and stderr                     |
| `state`                | The team database, the lock, and the generated agent files. Agents cannot read it |

The lock is an SQLite file with an open exclusive transaction. The operating system frees it when the supervisor dies, so `status` does not take another process with the same pid for the supervisor.

The supervisor looks at the process tree of each agent every 2 seconds. When an agent crashes, it can miss a tool process that started after the last look.

## The fake `claude`

`test/fake-claude.ts` speaks stream-json. It plays a scenario, one list of steps for each user message, and records its arguments, the names of its environment variables, and its stdin. To teach it something new, add a step to `test/fake-claude-format.ts`. `test/operator.ts` gives each test its own home folder and puts the fake on `PATH` as `claude`.

## Skills

`skills-lock.json` records the source repository, commit, path, and hash of each skill. To move to a newer version, name the commit you want:

```sh
pnpm dlx skills add 'mattpocock/skills#<commit>' --skill pr tdd --agent universal --copy
```

## Checks

The pre-commit hook stops when `node_modules` is missing. Otherwise it runs lint, format check, typecheck, and the file size check in parallel.

CI (GitHub Actions) runs on pull requests and on pushes to `main`: typecheck → lint → format check → file size → test → build. The `check` job waits for every other job and fails if any of them failed, was cancelled, or was skipped. `check` is the status check that `main` requires, so do not rename it. When you add a job, add it to the `needs` of `check` and to the results that `check` tests.
