import { once } from "node:events";

import { Board } from "../board/board.ts";
import { Delivery } from "../delivery/delivery.ts";
import { readClaudeVersion } from "../runner/claude-version.ts";
import { findAgentProcesses, ProcessTree } from "../runner/process-tree.ts";
import { BoardServer } from "../tools/board-server.ts";
import { saveOperatorAccess } from "../tools/operator-access.ts";
import { loadConfig } from "./config.ts";
import type { TeamDatabase } from "./database.ts";
import { readManifest, type TeamFolder } from "./folder.ts";
import { LEAD } from "./lead.ts";
import { describeError } from "./operator-error.ts";
import { type AgentPlan, Roster, type RunningAgent } from "./roster.ts";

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
    const onError = (error: unknown): void => this.#broken.reject(error);
    const roster = new Roster({
      team: this.#team,
      limits: readManifest(this.#team).limits,
      config,
      database: this.#database,
      board,
      server,
      delivery: new Delivery(board, onError),
      stop: this.#stop,
      onError,
    });
    try {
      return await this.#waitForEnding(await roster.start(plans));
    } finally {
      await roster.endAll();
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
}
