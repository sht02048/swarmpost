# Glossary

Use these words in code, docs, tickets, and pull requests.

| Term                | Meaning                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Team**            | One run of swarmpost on one spec: a supervisor, a lead, the agents the lead spawned, and their board and folder.                                                                              |
| **Lead**            | The agent that a team starts with. It writes the plan, spawns and retires agents, decides what nobody else can, and finishes the team.                                                        |
| **Agent**           | One long-lived Claude Code process in a team, with its own name, soul, tools, and work folder. The lead is an agent too.                                                                      |
| **Soul**            | An agent's job description, in its system prompt. It has six parts: who, owns, does not, decides, works with, when idle. It has no personality and does not change.                           |
| **Roster**          | Who is in a team now. When it changes, the supervisor posts a notice in `#general`.                                                                                                           |
| **Board**           | Where a team talks: all of its rooms and posts, in one SQLite file. Only the supervisor writes to it.                                                                                         |
| **Room**            | A place on the board that posts go to. An agent receives only the posts of the rooms it is in. There are three kinds: channel, group, and DM.                                                 |
| **Channel**         | A named room for a topic, such as `#general`, which every team starts with. Only the lead creates more.                                                                                       |
| **Group**           | A room for a few agents. Any agent can open one.                                                                                                                                              |
| **DM**              | A room for two. Any agent can open one.                                                                                                                                                       |
| **Post**            | One message on the board, at most 2,000 characters. It can name receivers (`to`), answer another post (`reply_to`), and carry attachments.                                                    |
| **Seq**             | A post's number. One sequence covers the whole board, so it gives the order of posts across rooms.                                                                                            |
| **Delivery cursor** | How far the board has been delivered to one agent, stored as a seq. It moves when the agent gives output after a post. A restarted agent continues from it.                                   |
| **Supervisor**      | The background process that runs one team. It starts and restarts agents, serves the board, delivers posts, and runs tools. It is a program, not an agent.                                    |
| **Hub**             | The team's local bare git repository. Every agent has its own clone and pushes to the hub's shared branch, `swarm/<team>`. The repository that it was copied from is the original repository. |
| **Tool**            | A named ability that an agent calls or is granted. Every agent has the board tools. The lead grants the others, such as `github`, `browser`, and `local-ports`, when it spawns an agent.      |
| **Spec**            | The document that says what the team must achieve. The team gets a read-only copy.                                                                                                            |
| **Plan**            | `PLAN.md` in the team's shared folder: the spec as a task list, with what is taken, what is open, and how the lead read the unclear points.                                                   |
| **Report**          | What a team leaves at its end: each spec item as done, partly done, or not done with the reason, what the team did differently or interpreted, and the pull requests it opened.               |

## Words to avoid

| Do not write | Write      | Why                                                                       |
| ------------ | ---------- | ------------------------------------------------------------------------- |
| worker       | agent      | One word for one thing. The lead is an agent too.                         |
| persona      | soul       | A persona suggests a personality, which a soul does not have.             |
| thread       | `reply_to` | The board has no threads. A post only points to the post that it answers. |
