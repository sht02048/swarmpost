# AGENTS.md

swarmpost runs a team of Claude Code agents that split one large goal among themselves by talking on a shared board. Structure, setup, and commands are in [CONTRIBUTING.md](CONTRIBUTING.md). The words team, lead, agent, soul, board, and the rest are defined in [GLOSSARY.md](GLOSSARY.md). The decisions behind the design, with their reasons, are in [`docs/adr/`](docs/adr).

## Where code goes

Each module is a folder in `src`. Create the folder with the first code that belongs in it.

- `contract`: the zod schemas of every `--json` output and of the input and output of every board MCP tool, plus the `protocol` number. **This is the only public contract.** Other programs import it as `swarmpost/contract`; every other module is internal and can change freely.
- `cli`: the `swarmpost` commands. It parses arguments, calls the other modules, and prints text or JSON.
- `team`: the config file, the team folder and database, the supervisor, state transitions, agent limits, the time limit, and the report.
- `runner`: one agent as one long-lived `claude -p` process: its arguments, environment, events, and restarts.
- `board`: the team's SQLite file: rooms, posts, and the seq.
- `hub`: the team's git repository: its creation, the check of every push, the socket that agents reach it by, and the copy to GitHub.
- `tools`: the board MCP server and its tokens, and the tools that the supervisor runs for agents outside the sandbox (`github`, `browser`, `local-ports`).
- `delivery`: what goes into an agent's stdin: headers, escaping, the delivery cursor, and the input log.
- `sandbox`: the Claude Code settings generated for each agent (file access, network allow list, and denied commands) and the environment variables that it gets.

Text that goes into system prompts is in `prompts`, not in code.

There is no plugin system.

## Public repository

- Never put real names, email addresses, hostnames, tailnet addresses, device names, accounts, local paths, or tokens in code, docs, settings, commit messages, or pull requests. A value that enters public history is hard to remove.
- Use made-up values such as `example.com` and `acme` in examples.

## Language

- Write everything in the repository in English: docs, code, commit messages, and pull request titles and bodies.
- Linear tickets are written in Korean.

## Workflow

- `main` is the only long-lived branch. It changes only through merged pull requests. Do not push to it directly.
- In a Ganger or Orca run, use the branch the run created. Do not create another one: Ganger finds the pull request by the run's branch name.
- Put the Linear key and its link on the first line of the pull request body. When a commit or pull request title carries the ticket number, write it as `(MIN-N)`. Pull requests that the Prepare release workflow opens have no Linear key.
- CI `check` must pass before a merge.
- To release a version, follow [`docs/releasing.md`](docs/releasing.md). Do not change `version` in `package.json` in any other pull request: a higher version on `main` makes a release tag.
- A maintainer decides when to release. Agents and Ganger runs do not start **Prepare release**, merge a release pull request, or push a `v*` tag. How the version goes up is in [Versioning](docs/releasing.md#versioning).
- Merge with a merge commit. Do not squash or rebase.
- When the merge risk in the pull request body is one-way and the blast radius is large, a person merges it. Other pull requests can be merged once the independent review and CI `check` pass.
- Do not bypass the pre-commit hook. Never use `--no-verify`.
- Run `pnpm install` in a new worktree before you commit. The hook uses the tools in `node_modules`.

## TypeScript

- Do not turn off these compiler options in `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `verbatimModuleSyntax`, `noPropertyAccessFromIndexSignature`.
- Do not turn off the oxlint rules: `no-explicit-any`, `no-unsafe-*`, `no-floating-promises`, and `switch-exhaustiveness-check` are errors, and warnings fail too.
- Parse external input (command output, stream-json events, MCP requests, config files, database rows) with a zod schema at the boundary and take the type from the schema. Do not attach a type with an `as` assertion: it changes the type without checking the value, so a bad value travels inward.

## Comments

- Do not write comments in code. Explain with tests, names, and structure, which are verified together with the code. A comment is not, and a stale one misleads the next agent.
- Exceptions:
  - Directives that tools require, such as `oxlint-disable` and `@ts-expect-error`.
  - TSDoc on what `contract` exports. Users of the package read it in their editor.

## File size

- Keep every code file, tests included, within 5,000 tokens (bytes / 4, rounded up). The pre-commit hook and CI block larger files.
- Split by responsibility. Do not delete code or pack several lines into one to get under the limit.

## Tests

- **Never run the real `claude` in a test.** It costs money, needs a login, and answers differently every time. Use the repository's fake `claude`, `test/fake-claude.ts`, a small Node program that speaks stream-json and follows a scenario file. `test/operator.ts` sets it up.
- Test what an operator or another program sees, not internal functions. The agreed seams are the `swarmpost` command run as a process, the board's HTTP MCP server, and real git for the hub.
- Replace `gh` with a fake command, and use a local bare repository in place of GitHub.

## Agent skills

- **Issue tracker:** Linear, team key `MIN`, project Swarm.
- **Domain words:** [GLOSSARY.md](GLOSSARY.md). Use them in code, docs, tickets, and pull requests.
- **Decisions:** [`docs/adr/`](docs/adr). Read the ones for the area you change. When you change a decision, add a new ADR that replaces the old one.
- **Skills:** in `.agents/skills`, pinned by `skills-lock.json`. Do not edit them by hand.
  - [`pr`](.agents/skills/pr/SKILL.md): when you write a pull request body. The section names come from [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md), not from the skill.
  - [`tdd`](.agents/skills/tdd/SKILL.md): when you build a feature or fix a bug. The seams in [Tests](#tests) are already agreed, so you do not need to confirm them again.
