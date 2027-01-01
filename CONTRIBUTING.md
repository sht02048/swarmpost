# Contributing

Read [`AGENTS.md`](AGENTS.md) for the working rules. Pull requests target `main`.

## Structure

swarmpost is one npm package, ESM only.

| Path                    | Content                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `src/<module>`          | The code, one folder per module, with its tests next to it. `AGENTS.md` lists them |
| `src/contract`          | The public contract, which other programs import as `swarmpost/contract`           |
| `src/cli`               | The `swarmpost` command                                                            |
| `prompts`               | The common rules, the lead's rules and soul, and the soul templates in `souls`     |
| `test`                  | The fake `claude` and the harness that runs `swarmpost` as an operator would       |
| `scripts`               | Checks that run in the pre-commit hook and CI                                      |
| `docs/adr`              | Architecture decision records                                                      |
| `docs/releasing.md`     | How a version gets to npm, and the setup that this needs                           |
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

### Install from source

To have your checkout as the `swarmpost` command, build it and link it. Run `pnpm build` again after each change:

```sh
pnpm install
pnpm build
npm link
```

`npm unlink -g swarmpost` removes it.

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
| `npm pack`             | Builds, then makes the tarball that npm gets                        |
| `pnpm check:install`   | Installs a tarball in an empty folder and runs its `swarmpost`      |

## How a team runs

```text
swarmpost start
├── supervisor-main (detached; holds state/supervisor.lock while it lives)
│   ├── board server on 127.0.0.1 (/mcp for agents, /say for the operator)
│   └── claude -p (the supervisor ends it with every process it started)
└── caffeinate -w <supervisor pid>
```

A post takes this way:

```text
send (agent, /mcp) or swarmpost say (/say)
└── Board.post: seq, room, author from the token, recipients
    └── Delivery: for each recipient, the posts after its delivery cursor
        └── AgentInput: input log, then stdin
            └── the agent's next output: the cursor moves
```

An agent joins and leaves this way:

```text
spawn (lead, /mcp)
└── Roster: check the name and the limits, write the agent's files, start claude -p
    ├── #general: "joined: <name> — <first line of its soul>", from supervisor
    └── first input: spec, plan, roster, the last 30 posts; then Delivery takes over

retire (lead), done (any other agent, after its turn ends), or one crash too many
└── Roster: end the process, free the place, "left: <name> (<why>)" in #general
```

An agent that is retired or done is off the board at once, so posts to it are refused, and it is `gone` when its process has ended. Lead gets no notice of what it did itself. An agent that crashed for good is `dead` and stays in its rooms.

A crashed agent comes back this way:

```text
the process ends, or AgentProcess ends it: working, no output for silentMinutes, no answer to an interrupt
└── Roster: end what it started → dead → at most 3 restarts within restartWindowMinutes
    ├── restart: new token and settings, claude --resume <session id> → restart notice → Delivery from the cursor
    └── too many: "left: <name> (dead: …)" in #general, DM to lead; for lead itself, the team fails
```

An agent that died before its first output has no conversation to resume. It starts again with `--session-id` and its first input, which the database keeps until then.

`swarmpost resume` starts a supervisor for a team that has none. It checks that `claude` runs, ends the processes that the old supervisor left, opens the board at a new address, and restarts every agent that is not `gone` in the same way. If the check fails, the team stays as it was.

`src/tools/definitions.ts` has every tool that lead can grant: its description, where it runs, the settings that it changes, and whether only one agent at a time can use it. `AgentLauncher` gives an agent with `local-ports` a range of ports. A lock file in `~/.local/state/swarmpost/ports` keeps the teams of one user apart. Only a listener whose working folder is inside the agent's folder is taken for a server of that agent.

`SIGTERM` and `SIGINT` do not end the team: the supervisor just dies, as in a computer restart, and `resume` can bring the team back.

With a repository, a commit takes this way:

```text
git push origin <branch> (agent, in its sandbox)
└── hub-client-main: connects git to the hub's socket
    └── HubServer (supervisor): git daemon → pre-receive-main checks every new commit → hub.git
        └── GitHub (supervisor): sees the change → git push to the original repository, no force
```

`push` and `open_pr` of the `github` tool go through the same `GitHub` object, one job at a time. It never touches the base branch, and the hub refuses every branch in `refs/upstream/`, where it keeps the branches of the original repository.

A team ends this way:

```text
finish (lead, /mcp)      → "Finished: …" in #general, up to 10 seconds for the last turns → finished
stop (SIGUSR2), --hours  → "Stopping: …" in #general, up to stopGraceSeconds              → stopped
stop --now (SIGQUIT)     → no notice                                                      → stopped
lead ends on its own, or the supervisor cannot go on                                      → failed
└── Supervisor: end every process → copy the hub to GitHub, delete the clones → write the report → set the final state
```

The report is the one that lead gave to `finish`, which is saved at once so that it survives a killed supervisor. Pull requests that agents opened are added to it. Without it, `report.ts` makes one from `PLAN.md`, the last posts, and the last activity of each agent. `plan.ts` reads the form of `PLAN.md` that `prompts/lead-rules.md` gives, so change them together.

When every agent has been idle for the `idleMinutes` in the limits of the team, `IdleWatch` lets `supervisor` ask lead once, by DM. It asks again only after an agent has used a tool since the last question.

`AgentInput` is the only code that writes to an agent's stdin. `swarmpost chat` and `status` read the database themselves.

Each agent has its own token, in `state/agents/<name>/mcp.json`. `swarmpost say` uses the operator's token, in `state/board-access.json`. An agent's token does not open `/say`, and the operator's token does not open `/mcp`. The supervisor's log has every request that the server refused.

A team folder has these parts:

| Path                       | Content                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `team.json`, `spec.md`     | What `new` was given. They do not change                                                                                     |
| `report.json`, `report.md` | What the team leaves at its end                                                                                              |
| `shared`                   | `PLAN.md`, which only the lead can write, and `attachments`, which every agent can write                                     |
| `agents/<name>`            | The agent's work folder, which is its clone in a team with a repository, and its temp folder                                 |
| `hub.git`                  | The hub of a team with a repository. Agents reach it only by its socket                                                      |
| `logs`                     | The supervisor's log, and each agent's exact input and stderr. Agents cannot read it, because an input can be a private post |
| `state`                    | The team database with the board, the lock, the board tokens, and the generated agent files. Agents cannot read it           |

The lock is an SQLite file with an open exclusive transaction. The operating system frees it when the supervisor dies, so `status` does not take another process with the same pid for the supervisor.

The supervisor looks at the process tree of each agent every 2 seconds. When an agent crashes, it can miss a tool process that started after the last look, unless that is in the agent's own process group or listens on one of its ports from a folder of the agent.

## The fake `claude`

`test/fake-claude.ts` speaks stream-json. It plays a scenario, one list of steps for each user message, and records its arguments, the names of its environment variables, and its stdin. A process that was started with `--resume` plays the lists in `resumed` instead of `turns`. The step `board` calls a board tool with the address and token of its MCP config. To teach it something new, add a step to `test/fake-claude-format.ts`. `test/operator.ts` gives each test its own home folder and puts the fake on `PATH` as `claude`. `startCrew` starts a team with more agents than the lead, through `test/crew-supervisor.ts`, without the notices that `spawn` posts. `test/repository.ts` makes a local original repository and runs real git in an agent's clone. Tests do not run the sandbox.

## Skills

`skills-lock.json` records the source repository, commit, path, and hash of each skill. To move to a newer version, name the commit you want:

```sh
pnpm dlx skills add 'mattpocock/skills#<commit>' --skill pr tdd --agent universal --copy
```

## Checks

The pre-commit hook stops when `node_modules` is missing. Otherwise it runs lint, format check, typecheck, and the file size check in parallel.

CI (GitHub Actions) runs on pull requests and on pushes to `main`: typecheck → lint → format check → file size → test → build → pack → install the package → publish dry run. It keeps the package as an artifact, which the release publishes. The `check` job waits for every other job and fails if any of them failed, was cancelled, or was skipped. `check` is the status check that `main` requires, so do not rename it. When you add a job, add it to the `needs` of `check` and to the results that `check` tests.
