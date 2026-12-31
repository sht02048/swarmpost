# 5. A soul is a six-part job description with no personality

## Context

The lead writes a soul for each agent it spawns. Many agent frameworks have a place for a backstory or a character. We tested whether that helps agents keep to their role and disagree when a claim is wrong.

Evidence: in 248 trials, souls that set out the job and its limits kept the role in 50 of 50 runs, and souls with lines such as "proactive, never idle" in 34 of 50. In 797 more trials, personality lines did not improve judgement and only made the tone harsher.

## Decision

A soul has six parts: who, owns, does not, decides, works with, when idle. It has no lines about personality, tone, or attitude. A behaviour that matters, such as checking a claim before agreeing, goes in "owns" as work to do.

`spawn` refuses a soul that misses a part or is over 2,000 characters, and says why. 300 to 1,500 characters is the recommended length.

The soul goes in the system prompt and does not change. The first concrete task comes as a DM from the lead.

## Consequences

- Agents stay in their role and take each other's work less often.
- `spawn` can check that the parts exist, but not that they are good. Templates help the lead write good ones.
- To change what an agent is for, the lead retires it and spawns another.
