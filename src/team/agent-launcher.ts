import type { AgentTool } from "../contract/index.ts";
import { type AgentHandlers, AgentProcess } from "../runner/agent-process.ts";
import { readSubscriptionToken } from "../runner/subscription-token.ts";
import type { Usage } from "../runner/usage.ts";
import { createAgentEnvironment } from "../sandbox/environment.ts";
import { endServersOn, type PortRange, PortRanges } from "../sandbox/ports.ts";
import type { BoardServer } from "../tools/board-server.ts";
import type { AgentActions } from "../tools/team-tools.ts";
import { createAgentFolder, writeAgentAccess } from "./agent-files.ts";
import type { Config } from "./config.ts";
import type { TeamDatabase } from "./database.ts";
import { type AgentFolder, agentFolder, type TeamFolder } from "./folder.ts";
import type { TeamRepository } from "./team-repository.ts";
import { MINUTE_MS, SECOND_MS } from "./timer.ts";

export interface LauncherServices {
  team: TeamFolder;
  config: Config;
  database: TeamDatabase;
  server: BoardServer;
  repository: TeamRepository | undefined;
}

export interface Launch {
  name: string;
  tools: AgentTool[];
  folder: AgentFolder;
  sessionId: string;
  isNewConversation: boolean;
  earlierUsage: Usage;
  actions: AgentActions;
  handlers: AgentHandlers;
  isStillWanted: () => boolean;
}

export class AgentLauncher implements Disposable {
  readonly #services: LauncherServices;
  readonly #ranges: PortRanges;
  readonly #ports = new Map<string, PortRange>();

  constructor(services: LauncherServices) {
    this.#services = services;
    this.#ranges = new PortRanges();
  }

  [Symbol.dispose](): void {
    this.#ranges[Symbol.dispose]();
  }

  createFolder(folder: AgentFolder, identity: { name: string; soul: string }): Promise<void> {
    return createAgentFolder(folder, identity, this.#services.repository);
  }

  async start(launch: Launch): Promise<AgentProcess | undefined> {
    const { team, config, server, repository } = this.#services;
    const { name, tools, folder, isStillWanted } = launch;
    const token = readSubscriptionToken();
    const ports = tools.includes("local-ports") ? await this.#portsOf(name) : null;
    await writeAgentAccess(team, folder, {
      name,
      tools,
      boardUrl: server.mcpUrl,
      boardToken: server.admit(name, launch.actions),
      allowedDomains: config.allowedDomains,
      repository,
    });
    if (!isStillWanted()) {
      return undefined;
    }
    return new AgentProcess(
      {
        command: config.claudeCommand,
        sessionId: launch.sessionId,
        isNewConversation: launch.isNewConversation,
        folder,
        environment: createAgentEnvironment(folder.temporary, token, ports),
        earlierUsage: launch.earlierUsage,
        silence: {
          longestMs: config.silentMinutes * MINUTE_MS,
          answerMs: config.interruptSeconds * SECOND_MS,
        },
      },
      launch.handlers,
    );
  }

  async endServersOf(name: string): Promise<void> {
    const ports = this.#ports.get(name);
    if (ports !== undefined) {
      await endServersOn(ports, agentFolder(this.#services.team, name).root);
    }
  }

  releasePortsOf(name: string): void {
    const ports = this.#ports.get(name);
    if (ports !== undefined) {
      this.#ports.delete(name);
      this.#ranges.release(ports);
    }
  }

  async #portsOf(name: string): Promise<PortRange> {
    const held = this.#ports.get(name);
    if (held !== undefined) {
      return held;
    }
    const { database } = this.#services;
    const earlier = database.read()?.agents.find((agent) => agent.name === name)?.firstPort ?? null;
    const ports = await this.#ranges.take(earlier);
    this.#ports.set(name, ports);
    database.setFirstPort(name, ports.first);
    return ports;
  }
}
