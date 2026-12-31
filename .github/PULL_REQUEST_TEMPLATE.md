<!--
A pull request is written so a person can judge it quickly. Keep it to one screen (about 30 lines) that a reviewer can decide on within a minute.
Use only the three sections below. Do not add or rename sections.
Leave out the work process, environment setup, typecheck results, checklists, and revision history.
Delete these comments before you publish.
-->

## Summary

<!--
Put the Linear key and link on the first line, then say why the change was made in one or two sentences.
Show the change with a picture rather than prose. Pick the one smallest picture that makes the point:
- Logic or state change: pseudocode
- Execution flow: call tree
- Processes, files, or state that belong to each other: tree
- File responsibilities or a wide refactor: shallow file tree
- Several parts exchanging data: Mermaid
-->

MIN-N <Linear link>

## Evidence

<!--
Report only what you actually ran. Do not report something unverified as passed.
Give one before/after pair. Fold long output into a single <details> at the end.
Paste command output or a test result. swarmpost has no UI, so a screenshot is rarely the best evidence.
The gates are the independent review (`.agents/pr-gates.json`) and CI `check`. Each result is ✅, ❌, or unverified.
-->

- **Before:** <failing test or output>
  **After:** <passing test or output>

| Gate               | Result | Evidence                                     |
| ------------------ | ------ | -------------------------------------------- |
| Independent review |        | Number of blocking items; non-blocking items |
| CI `check`         |        | Run result for the head SHA                  |

**Not verified:** <item and who should check it, or "none">

## Merge risk

<!--
Door: two-way if a revert after the merge restores the original state. One-way if traces remain after a revert; give the reason in one line.
One-way examples: storage format migrations, deleted or converted data, changes to the `contract` schemas, the config file format, or anything else others depend on.
Blast radius: name what the change reaches in one word (for example contract, cli, team, runner, board, tools, delivery, sandbox, ci, docs), then small or large.
When it is one-way and large, a person merges it (AGENTS.md).
-->

**Door:** <two-way / one-way — reason>

**Blast radius:** <one word> · <small / large>
