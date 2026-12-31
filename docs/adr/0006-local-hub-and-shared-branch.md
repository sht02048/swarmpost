# 6. Teams work on a local hub with one shared branch

## Context

Agents that work on the same code need each other's changes within minutes. A pull request for each change is too slow for that, and giving every agent a GitHub login puts the operator's token within reach of all of them.

Evidence: the pilot project made 560 commits through one shared bare repository, and one push contained conflict markers.

## Decision

A team with a repository gets a local bare repository, the hub, with one shared branch, `swarm/<team>`. Every agent has its own clone of the hub and pushes to that branch.

The hub refuses a push that contains conflict markers, very large files, or strings that look like secrets, and refuses every force push. It says why.

The supervisor copies the team branch to GitHub within a minute of each change. Pushing other branches and opening pull requests go through the `github` tool, which runs outside the sandbox with the operator's login. The lead decides who gets it. swarmpost never opens a pull request on its own and never merges one.

## Consequences

- Agents share code in minutes, and the work survives the loss of the machine.
- Agents never see the GitHub token.
- Agents meet conflicts early and solve them in their own clones.
- Broken code can reach the shared branch. The hub checks what a push contains, not whether it works.
- Clones use more disk than worktrees, but keep each agent's writes inside its own folder. They are deleted when the team finishes.
