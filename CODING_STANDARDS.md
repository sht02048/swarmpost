# Coding standards

This document is read at the review stage. The independent review compares a pull request's diff against these rules.

- A violation does not block the merge. The reviewer reports it as a non-blocking item and cites the rule title.
- The rules apply only to lines the diff writes or changes. Do not ask for fixes in existing code. Lines that show up as added because a file was moved or renamed count as existing code.
- Add a rule only when all of these hold: lint, format, and typecheck cannot catch it; it has come up at least twice in review findings or CI failures; and it can be judged from the diff and a repository search alone.
- There is no review history yet, so the first rules are only those with clear grounds in the design decisions.
- When a rule can become a lint rule, move it there and delete it here.
- Working rules that are in `AGENTS.md` are not repeated here.

Names in the examples are illustrative.

## Define the shape of JSON output and MCP tools once, in `contract`

Every `--json` output and the input and output of every MCP tool have one definition: a zod schema in `src/contract`. Other modules import the schema or its type and do not write the shape again.

```ts
// Avoid: the command writes the shape again
interface TeamStatus {
  protocol: number;
  name: string;
}

// Prefer: the command takes the type from the contract
import { protocol, type StatusOutput } from "../contract/index.ts";

const output: StatusOutput = { protocol, team, agents };
```

Why: other programs parse the output with the same schemas. With a second definition, a change reaches only one of them.

Grounds: MIN-250

## Only the supervisor writes to the board database

Code that runs in the CLI, an agent, or a tool process asks the supervisor to write. It does not open the database for writing.

```ts
// Avoid: the CLI inserts the post itself
const db = new DatabaseSync(boardPath);
db.prepare("INSERT INTO posts (room, body) VALUES (?, ?)").run(room, body);

// Prefer: the CLI asks the supervisor; reading is fine
await supervisor.say({ room, body });
const db = new DatabaseSync(boardPath, { readOnly: true });
```

Why: one writer keeps the seq in order, fixes the sender of each post, and knows at once that there is something to deliver.

Grounds: [ADR 3](docs/adr/0003-one-http-mcp-board-server-per-team.md)

## Every input to an agent goes through the input log

Write to an agent's stdin in one place, which records the exact input in the team's input log. This includes notices, restart messages, and the first input, not only posts.

```ts
// Avoid: this input leaves no record
agent.stdin.write(`${JSON.stringify(restartNotice)}\n`);

// Prefer
await delivery.send(agent, restartNotice);
```

Why: the log is the only way to see later what an agent actually received. One input that goes around it makes the whole log unreliable.

Grounds: MIN-250

## Do not block the supervisor

Do not use a blocking sleep, a synchronous child process, or a busy loop in code that the supervisor runs. Wait with timers and events.

```ts
// Avoid
Atomics.wait(flag, 0, 0, 60_000);
execFileSync("git", ["push", "origin", branch]);

// Prefer
import { setTimeout as delay } from "node:timers/promises";

await delay(60_000, undefined, { signal });
await execFileAsync("git", ["push", "origin", branch]);
```

Why: one process serves the board and delivers posts to every agent. While it blocks, the whole team stops talking.

Grounds: MIN-250

## Keep secrets out of logs, output, and error messages

Do not put a token, or an object that contains one, in a log line, `--json` output, a report, or an error message. Name the secret or its owner instead.

```ts
// Avoid
throw new Error(`Unknown token ${token}`);
log.info("starting agent", { env });

// Prefer
throw new Error("Unknown board token");
log.info("starting agent", { name, envNames: Object.keys(env) });
```

Why: logs and reports stay on disk after the team ends, and agents and other programs read some of them.

Grounds: [ADR 3](docs/adr/0003-one-http-mcp-board-server-per-team.md), MIN-250
