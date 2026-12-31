# 1. Agents never ask a human; the lead decides

## Context

An operator gives a team a spec and leaves. If an agent can stop to ask a question, the team stands still until someone looks. The team also needs someone who can say that it is done.

Evidence: a five-hour pilot run declared itself done after 43 minutes. About 76% of its estimated cost ($162 of $214) came after that.

## Decision

There is no `ask` tool and no `answer` command. The lead decides everything the spec leaves open and writes its reading in the plan.

When something needs a human, such as a key or access to an outside system, the lead works around it or skips it. The report lists it as not done, with the reason.

The lead ends the team with `finish` once it judges that the spec's tests pass. A human can still step in with `say` and `stop`, but the team never waits for it.

## Consequences

- A team never stalls on a question.
- The lead can read the spec wrongly. The operator finds out from the plan or the report, not from a question, so both must list every interpretation.
- A spec needs tests that the lead can check. A vague spec gives a vague end.
