# 8. A post counts as delivered when the agent gives output after it

## Context

A dead agent is restarted on its conversation and must get the posts that it missed. The delivery cursor says where to go on. A write to the stdin of a process succeeds as soon as the bytes are in the pipe, even when the process hangs and never reads them. If the cursor moved then, every post that came in while an agent was stuck would be lost at the restart, and an agent is restarted exactly because it was stuck or crashed.

`claude` can repeat each user message on its stdout (`--replay-user-messages`). It is not documented when it does this for a message that arrives in the middle of a turn, so the cursor would depend on behavior that a release can change.

## Decision

The supervisor remembers in memory how far it has written, and moves the cursor in the database when the agent's next output arrives. The answer to a control request does not count as output. A restart, by the running supervisor or by `resume`, continues from the cursor.

The first input works the same way. The database keeps it until the first output. An agent that died before that starts a new conversation with it, because `claude --resume` finds no conversation then.

## Consequences

- A post that was written to a hanging or dying agent is written again after the restart.
- An agent can get a post twice, when it had read the post but died before any output. The number of the post is the same, and the common rules say not to act on it twice.
- An agent that gives output just after a post was written, and dies before it reads the post, still loses it. `read` shows it.
