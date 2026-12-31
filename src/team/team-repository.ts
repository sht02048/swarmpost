import { readdir, rm } from "node:fs/promises";

import { GitHub } from "../hub/github.ts";
import { HubServer } from "../hub/hub-server.ts";
import { installPushCheck, type Repository } from "../hub/repository.ts";
import type { Config } from "./config.ts";
import { agentFolder, type TeamFolder } from "./folder.ts";
import { SECOND_MS } from "./timer.ts";

const LAST_COPY_MS = 30 * SECOND_MS;
const BYTES_PER_MB = 1024 * 1024;

export const CLOSE_REPOSITORY_MS = LAST_COPY_MS + 15 * SECOND_MS;

export class TeamRepository implements AsyncDisposable {
  readonly description: Repository;
  readonly github: GitHub;
  readonly #server: HubServer;

  private constructor(description: Repository, github: GitHub, server: HubServer) {
    this.description = description;
    this.github = github;
    this.#server = server;
  }

  static async open(
    team: TeamFolder,
    repository: Repository,
    config: Config,
  ): Promise<TeamRepository> {
    await installPushCheck(team.hub, Math.floor(config.maxFileMegabytes * BYTES_PER_MB));
    const server = await HubServer.start(team.hub);
    const github = new GitHub({ hub: team.hub, repository, command: config.githubCommand });
    void github.follow(config.mirrorSeconds * SECOND_MS);
    return new TeamRepository(repository, github, server);
  }

  get socket(): string {
    return this.#server.socket;
  }

  clone(directory: string): Promise<void> {
    return this.#server.clone(directory, this.description.teamBranch);
  }

  reconnect(clone: string): Promise<void> {
    return this.#server.reconnect(clone);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#server[Symbol.asyncDispose]();
    await this.github[Symbol.asyncDispose]();
  }
}

async function deleteClones(team: TeamFolder): Promise<void> {
  const agents = await readdir(team.agents).catch(() => []);
  await Promise.all(
    agents.map((agent) =>
      rm(agentFolder(team, agent).work, { recursive: true, force: true, maxRetries: 3 }),
    ),
  );
}

export async function closeRepository(
  team: TeamFolder,
  repository: Repository,
  { keepClones }: { keepClones: boolean },
): Promise<void> {
  const github = new GitHub({ hub: team.hub, repository, command: "" });
  await github.copyAll(LAST_COPY_MS);
  if (!keepClones) {
    await deleteClones(team);
  }
}
