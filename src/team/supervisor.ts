import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { AgentProcess } from "../runner/agent-process.ts";
import { readClaudeVersion } from "../runner/claude-version.ts";
import { findAgentProcesses, ProcessTree } from "../runner/process-tree.ts";
import { readSubscriptionToken } from "../runner/subscription-token.ts";
import { createAgentEnvironment } from "../sandbox/environment.ts";
import { createAgentSettings } from "../sandbox/settings.ts";
import { type Config, loadConfig, secretsDirectory } from "./config.ts";
import type { AgentActivity, TeamDatabase } from "./database.ts";
import { type AgentFolder, agentFolder, type TeamFolder } from "./folder.ts";
import { createFirstInput, createSystemPrompt, LEAD, readLeadSoul } from "./lead.ts";
import { describeError } from "./operator-error.ts";

type Ending = { state: "stopped" } | { state: "failed"; failure: string };

const STOPPED: Ending = { state: "stopped" };

export class Supervisor {
  readonly #team: TeamFolder;
  readonly #database: TeamDatabase;
  readonly #stop: AbortSignal;
  readonly #broken = Promise.withResolvers<never>();

  constructor(team: TeamFolder, database: TeamDatabase, stop: AbortSignal) {
    this.#team = team;
    this.#database = database;
    this.#stop = stop;
    this.#broken.promise.catch(() => undefined);
  }

  async run(): Promise<void> {
    const ending = await this.#work().catch((error: unknown): Ending => {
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

  async #work(): Promise<Ending> {
    const config = loadConfig();
    this.#database.setClaudeVersion(await readClaudeVersion(config.claudeCommand, this.#stop));
    const folder = agentFolder(this.#team, LEAD);
    const lead = await this.#startLead(folder, config);
    try {
      await lead.send(createFirstInput(this.#team, folder));
      return await this.#waitForEnding(lead);
    } finally {
      await lead.end();
      await lead.exited;
      this.#database.endAgent(LEAD, this.#stop.aborted ? "gone" : "dead");
    }
  }

  #waitForEnding(lead: AgentProcess): Promise<Ending> {
    const stopped = this.#stop.aborted
      ? Promise.resolve(STOPPED)
      : once(this.#stop, "abort").then(() => STOPPED);
    const died = lead.exited.then((reason): Ending => ({
      state: "failed",
      failure: `${LEAD} ended on its own: ${reason}`,
    }));
    return Promise.race([stopped, died, this.#broken.promise]);
  }

  async #startLead(folder: AgentFolder, config: Config): Promise<AgentProcess> {
    const soul = readLeadSoul();
    const sessionId = randomUUID();
    const token = readSubscriptionToken();
    await this.#writeAgentFiles(folder, soul, config);
    const lead = new AgentProcess(
      {
        command: config.claudeCommand,
        sessionId,
        folder,
        environment: createAgentEnvironment(folder.temporary, token),
      },
      (activity) => this.#recordActivity(LEAD, activity),
    );
    try {
      this.#database.addAgent({
        name: LEAD,
        sessionId,
        soulFirstLine: soul.split("\n", 1).join(),
        tools: [],
      });
    } catch (error) {
      await lead.end();
      throw error;
    }
    return lead;
  }

  async #writeAgentFiles(folder: AgentFolder, soul: string, config: Config): Promise<void> {
    for (const directory of [folder.work, folder.temporary, dirname(folder.settings)]) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
    }
    const settings = createAgentSettings(
      {
        teamRoot: this.#team.root,
        writableDirectories: [folder.work, folder.temporary, this.#team.attachments],
        writableFiles: [this.#team.plan],
        privateDirectories: [this.#team.state, secretsDirectory()],
      },
      config.allowedDomains,
    );
    await writeFile(folder.settings, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    await writeFile(folder.systemPrompt, createSystemPrompt(soul), { mode: 0o600 });
  }

  #recordActivity(name: string, activity: AgentActivity): void {
    try {
      this.#database.setAgentActivity(name, activity);
      this.#database.setTeamState(activity.state === "working" ? "working" : "idle");
    } catch (error) {
      this.#broken.reject(error);
    }
  }
}
