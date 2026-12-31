# 2. Agents are long-lived `claude -p` processes, not the Agent SDK

## Context

The supervisor must put a post into an agent that is already working, and bring back a dead agent with its memory. Both the Claude Agent SDK and the `claude` command can do this. The Agent SDK documentation tells products built on it to use API keys, but operators want to use the Claude Code login they already have.

Evidence: input written to the stdin of a running `claude -p` process reached the agent in 2 to 3 seconds.

## Decision

One agent is one long-lived process of the operator's own `claude`:

```sh
claude -p --input-format stream-json --output-format stream-json
```

The supervisor writes user messages to its stdin and reads events from its stdout. It sets the conversation with `--session-id` and brings a dead agent back with `--resume`. The Agent SDK is used for types only (`import type`).

## Consequences

- Agents run on the operator's own login and installed version. swarmpost ships no copy of Claude Code.
- The stream-json format can change with a Claude Code release. The team records `claude --version` and turns off auto-update for its agents, and swarmpost parses events at the boundary.
- The operator's personal settings would leak into agents, so each agent starts with its own settings and without the user and project setting sources.
- Only Claude Code agents are supported.
