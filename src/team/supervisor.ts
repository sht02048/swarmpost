import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { Board } from "../board/board.ts";
import { Delivery } from "../delivery/delivery.ts";
import { createUserMessage } from "../delivery/input.ts";
import { AgentProcess } from "../runner/agent-process.ts";
import { readClaudeVersion } from "../runner/claude-version.ts";
import { findAgentProcesses, ProcessTree } from "../runner/process-tree.ts";
import { readSubscriptionToken } from "../runner/subscription-token.ts";
import { createAgentEnvironment } from "../sandbox/environment.ts";
import { createAgentMcpConfig } from "../sandbox/mcp-config.ts";
import { createAgentSettings } from "../sandbox/settings.ts";
import { BoardServer } from "../tools/board-server.ts";
import { saveOperatorAccess } from "../tools/operator-access.ts";
import { type Config, loadConfig, secretsDirectory } from "./config.ts";
import type { AgentActivity, TeamDatabase } from "./database.ts";
import { type AgentFolder, agentFolder, type TeamFolder } from "./folder.ts";
import { createSystemPrompt, LEAD } from "./lead.ts";
import { describeError } from "./operator-error.ts";

export interface AgentPlan {
  name: string;
  soul: string;
  createFirstInput: (folder: AgentFolder) => string;
}

interface RunningAgent {
  plan: AgentPlan;
  folder: AgentFolder;
  process: AgentProcess;
  closed: Promise<void>;
}

interface Services {
  config: Config;
  server: BoardServer;
  delivery: Delivery;
}

type Ending = { state: "stopped" } | { state: "failed"; failure: string };

const STOPPED: Ending = { state: "stopped" };

export class Supervisor {
  readonly #team: TeamFolder;
  readonly #database: TeamDatabase;
  readonly #stop: AbortSignal;
  readonly #broken = Promise.withResolvers<never>();
  #ending = false;

  constructor(team: TeamFolder, database: TeamDatabase, stop: AbortSignal) {
    this.#team = team;
    this.#database = database;
    this.#stop = stop;
    this.#broken.promise.catch(() => undefined);
  }

  async run(plans: AgentPlan[], onReady: () => void): Promise<void> {
    const ending = await this.#work(plans, onReady).catch((error: unknown): Ending => {
      if (this.#stop.aborted) {
        return STOPPED;
      }
      console.error(error);
      return { state: "failed", failure: describeError(error) };
    });
    this.#database.endTeam(ending.state, "failure" in ending ? ending.failure : null);
  }

  async endOrphans(): Promise<void> {
    const agents = this.#database.read()?.agents ?? [];
    const leaders = await findAgentProcesses(agents.map(({ sessionId }) => sessionId));
    await Promise.all(leaders.map((leader) => new ProcessTree(leader).end()));
    for (const { name, state } of agents) {
      if (state !== "dead") {
        this.#database.endAgent(name, "gone");
      }
    }
    this.#database.endTeam("stopped", null);
  }

  async #work(plans: AgentPlan[], onReady: () => void): Promise<Ending> {
    using board = new Board(this.#team.database);
    for (const { name } of plans) {
      board.addAgent(name);
    }
    await using server = await BoardServer.start(board, this.#team.attachments);
    await saveOperatorAccess(this.#team.boardAccess, server.operatorAccess);
    onReady();
    const config = loadConfig();
    this.#database.setClaudeVersion(await readClaudeVersion(config.claudeCommand, this.#stop));
    const delivery = new Delivery(board, (error) => this.#broken.reject(error));
    const agents: RunningAgent[] = [];
    try {
      for (const plan of plans) {
        agents.push(await this.#startAgent(plan, { config, server, delivery }));
      }
      for (const agent of agents) {
        this.#giveFirstInput(agent, delivery);
      }
      return await this.#waitForEnding(agents);
    } finally {
      this.#ending = true;
      await Promise.all(agents.map((agent) => this.#endAgent(agent)));
    }
  }

  #waitForEnding(agents: RunningAgent[]): Promise<Ending> {
    const stopped = this.#stop.aborted
      ? Promise.resolve(STOPPED)
      : once(this.#stop, "abort").then(() => STOPPED);
    const died = agents
      .filter(({ plan }) => plan.name === LEAD)
      .map(({ process }) =>
        process.exited.then((reason): Ending => ({
          state: "failed",
          failure: `${LEAD} ended on its own: ${reason}`,
        })),
      );
    return Promise.race([stopped, ...died, this.#broken.promise]);
  }

  #giveFirstInput({ plan, folder, process }: RunningAgent, delivery: Delivery): void {
    process.send(createUserMessage(plan.createFirstInput(folder))).then(
      (delivered) => {
        if (delivered) {
          delivery.attach(plan.name, process);
        }
      },
      (error: unknown) => this.#broken.reject(error),
    );
  }

  async #startAgent(plan: AgentPlan, services: Services): Promise<RunningAgent> {
    const { config, server, delivery } = services;
    const { name, soul } = plan;
    const folder = agentFolder(this.#team, name);
    const sessionId = randomUUID();
    const token = readSubscriptionToken();
    await this.#writeAgentFiles(folder, plan, services);
    const process = new AgentProcess(
      {
        command: config.claudeCommand,
        sessionId,
        folder,
        environment: createAgentEnvironment(folder.temporary, token),
      },
      (activity) => this.#recordActivity(name, activity),
    );
    try {
      this.#database.addAgent({
        name,
        sessionId,
        soulFirstLine: soul.split("\n", 1).join(),
        tools: [],
      });
    } catch (error) {
      await process.end();
      throw error;
    }
    const closed = process.exited.then(async () => {
      const state = this.#ending || this.#stop.aborted ? "gone" : "dead";
      delivery.detach(name);
      await server.dismiss(name);
      await process.end();
      this.#database.endAgent(name, state);
      if (!this.#ending) {
        this.#database.updateTeamState();
      }
    });
    closed.catch((error: unknown) => this.#broken.reject(error));
    return { plan, folder, process, closed };
  }

  async #endAgent({ process, closed }: RunningAgent): Promise<void> {
    await process.end();
    await closed;
  }

  async #writeAgentFiles(
    folder: AgentFolder,
    { name, soul }: AgentPlan,
    { config, server }: Services,
  ): Promise<void> {
    for (const directory of [folder.work, folder.temporary, dirname(folder.settings)]) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
    }
    const settings = createAgentSettings(
      {
        teamRoot: this.#team.root,
        writableDirectories: [folder.work, folder.temporary, this.#team.attachments],
        writableFiles: [this.#team.plan],
        privateDirectories: [this.#team.state, this.#team.logs, secretsDirectory()],
      },
      config.allowedDomains,
    );
    const mcpConfig = createAgentMcpConfig(server.mcpUrl, server.admit(name));
    await writeFile(folder.settings, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    await writeFile(folder.mcpConfig, JSON.stringify(mcpConfig), { mode: 0o600 });
    await writeFile(folder.systemPrompt, createSystemPrompt(soul), { mode: 0o600 });
  }

  #recordActivity(name: string, activity: AgentActivity): void {
    try {
      this.#database.setAgentActivity(name, activity);
      this.#database.updateTeamState();
    } catch (error) {
      this.#broken.reject(error);
    }
  }
}
