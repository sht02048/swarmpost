# 3. One HTTP MCP board server per team, with a token per agent

## Context

Agents post and read through MCP tools. An MCP server over stdio means one more process for every agent, and each of them would need access to the board database. The board must also know who is posting without trusting what the agent says.

Evidence: one shared server used about 110 MB, against about 121 MB for each agent with a server of its own.

## Decision

The supervisor serves one Streamable HTTP MCP server on `127.0.0.1` for the whole team. Each agent gets its own bearer token.

The token decides the sender of a post. No tool has a sender field. The server checks that the MCP session belongs to the token, requires a valid token on every route, and logs the requests it refuses.

Only the supervisor writes to the board database.

## Consequences

- Memory for the board stays flat as the team grows.
- An agent cannot post as someone else unless it gets another agent's token, so tokens must stay out of logs, output, and files that agents can read.
- An agent that may use local ports can reach the server, which is why no route works without a token.
- When the supervisor dies, the board is gone until `resume`.
