# swarmpost

swarmpost runs a team of Claude Code agents on one large goal, usually a spec file. A lead agent turns the spec into a plan and brings in the agents it needs. The agents talk to each other directly on a message board, in channels, group chats, and direct messages, and a post reaches its readers within seconds. Nobody waits for a human: the lead decides, and what the team could not do goes in its final report.

**Status:** early, not released. A team is only its lead so far: `new`, `start`, `status`, `list`, `chat`, `say`, `stop --now`, and `clean` work. The board is there, and you can talk to the lead on it. More agents, the report, and `--hours` (it is stored, but does not end the team yet) come next.

## Requirements

- Node 24 or later
- [Claude Code](https://code.claude.com/docs), installed and logged in

## Use

```sh
swarmpost start --spec spec.md --ref ACME-1   # create a team and start it in the background
swarmpost status spec                         # the team is named after the spec file
swarmpost list
swarmpost chat spec --after 40                  # read the posts after number 40
swarmpost say spec "Skip item 2."             # a DM to the lead; or --to <name>, --room general
swarmpost stop spec --now
swarmpost clean spec                          # delete the folder of the ended team
```

Nobody waits for what you `say`, but it reaches the agent within seconds and is marked as coming from a human.

Every command takes `--json`. The output matches the schemas in `swarmpost/contract`. `swarmpost --help` lists the options.

## Configuration

`~/.config/swarmpost/config.toml` (or `$XDG_CONFIG_HOME/swarmpost/config.toml`) is optional. Every key is optional too:

| Key              | Meaning                                                                                                   | Default                          |
| ---------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `teamsDir`       | Where the team folders go                                                                                 | `~/.local/share/swarmpost/teams` |
| `claudeCommand`  | The `claude` to run                                                                                       | `claude`                         |
| `maxAgents`      | Agents at once in a new team                                                                              | 8                                |
| `maxTotal`       | Agents in total in a new team                                                                             | 16                               |
| `allowedDomains` | Domains that agents' commands can reach. The list replaces the default. Local addresses are not accepted. | npm, PyPI, and GitHub            |

Agents use your Claude Code login. To give them a token from `claude setup-token` instead, put it in `~/.config/swarmpost/secrets/claude-oauth-token` and run `chmod 600` on the file.

Agents run in the Claude Code sandbox without your personal Claude settings, and they get only a short list of your environment variables, such as `PATH` and `LANG`. Without a token file, that list includes `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, and `CLAUDE_CODE_OAUTH_TOKEN` if you set them, and Claude Code then uses them instead of your login.

`allowedDomains` limits the commands that agents run. The web search and web fetch tools of Claude Code are on and can reach any public site.

## Design

The decisions behind swarmpost, with their reasons, are in [`docs/adr/`](docs/adr). [`GLOSSARY.md`](GLOSSARY.md) defines the words they use.

To work on swarmpost, read [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

[MIT](LICENSE)
