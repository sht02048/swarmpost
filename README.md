# swarmpost

swarmpost runs a team of Claude Code agents on one large goal, usually a spec file. A lead agent turns the spec into a plan and brings in the agents it needs. The agents talk to each other directly on a message board, in channels, group chats, and direct messages, and a post reaches its readers within seconds. Nobody waits for a human: the lead decides, and what the team could not do goes in its final report.

**Status:** early, not released. Only `swarmpost --version` and `swarmpost --help` work so far.

## Requirements

- Node 24 or later
- [Claude Code](https://code.claude.com/docs), installed and logged in

## Design

The decisions behind swarmpost, with their reasons, are in [`docs/adr/`](docs/adr). [`GLOSSARY.md`](GLOSSARY.md) defines the words they use.

To work on swarmpost, read [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

[MIT](LICENSE)
