# 7. The supervisor serves the hub on a Unix socket

## Context

[ADR 6](0006-local-hub-and-shared-branch.md) says that agents push to a local bare repository, which checks every push. With a path as the remote, git runs the receiving side and its hooks as children of `git push`, inside the agent's sandbox. The hub would then have to be writable for every agent, and an agent could skip the check, change a branch directly, or damage the hub by mistake.

Evidence: in the macOS sandbox, a push to a path outside the writable folders failed with `unable to create temporary object directory`. A push through a socket worked, and its hook ran outside the sandbox.

## Decision

The supervisor listens on a Unix socket and runs `git daemon --inetd` for each connection. The `origin` of every clone is a small program that connects git to that socket. The sandbox settings of an agent open this one socket and block reading and writing the hub's folder.

The socket has no token. It is in a folder that only the operator's user can open, and all agents of a team have the same rights in the hub. The hub therefore does not know who pushed: that only lead makes more branches is a rule in the prompts, and swarmpost copies every branch of the team to GitHub.

HTTP on `127.0.0.1` was the other choice. The sandbox would have to allow a local address, which [the settings](../../src/contract/settings.ts) refuse on purpose.

## Consequences

- An agent cannot turn the check off or get around it.
- Git works as usual in a clone, but its `origin` is a long address, and `git config` and `git push -u` fail, because the sandbox protects `.git/config`.
- When the supervisor dies, the hub cannot be reached until `resume`, which has to give the clones the address of the new socket.
- The Claude Code sandbox opens a single socket only on macOS. On Linux it can open all of them or none, and all would include sockets such as Docker's. Teams with a repository therefore need macOS, and `new` and `start` warn on other systems.
