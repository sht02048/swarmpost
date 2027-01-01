import { once } from "node:events";

import { Board } from "../board/board.ts";
import { BoardError } from "../board/board-error.ts";
import type { Report } from "../contract/index.ts";
import { Delivery } from "../delivery/delivery.ts";
import { readClaudeVersion } from "../runner/claude-version.ts";
import { findAgentProcesses, ProcessTree } from "../runner/process-tree.ts";
import { BoardServer } from "../tools/board-server.ts";
import { saveOperatorAccess } from "../tools/operator-access.ts";
import { type Config, loadConfig } from "./config.ts";
import { type AgentRecord, isRunning, type TeamDatabase } from "./database.ts";
import { agentFolder, completeLimits, readManifest, type TeamFolder } from "./folder.ts";
import { LEAD } from "./lead.ts";
import { describeError } from "./operator-error.ts";
import { addPullRequests, createDefaultReport, readReport, saveReport } from "./report.ts";
import { PortRanges } from "../sandbox/ports.ts";
import { readSubscriptionToken } from "../runner/subscription-token.ts";
import { sortForResume } from "./resume.ts";
import { type AgentPlan, Roster } from "./roster.ts";
import { closeRepository, TeamRepository } from "./team-repository.ts";
import { HOUR_MS, SECOND_MS, waitUntil } from "./timer.ts";

type Ending = { state: "finished" } | { state: "stopped" | "failed"; reason: string };

const FINISHED: Ending = { state: "finished" };
const STOPPED: Ending = { state: "stopped", reason: "stopped by operator" };
const OUT_OF_TIME: Ending = { state: "stopped", reason: "time limit reached" };

export interface StopSignals {
  now: AbortSignal;
  afterWrapUp: AbortSignal;
}

async function aborted(signal: AbortSignal): Promise<void> {
  if (!signal.aborted) {
    await once(signal, "abort");
  }
}

export class Supervisor {
  readonly #team: TeamFolder;
  readonly #database: TeamDatabase;
  readonly #stop: StopSignals;
  readonly #broken = Promise.withResolvers<never>();
  readonly #finished = Promise.withResolvers<void>();
  readonly #leadDied = Promise.withResolvers<string>();
  #report: Report | undefined;

  constructor(team: TeamFolder, database: TeamDatabase, stop: StopSignals) {
    this.#team = team;
    this.#database = database;
    this.#stop = stop;
    this.#broken.promise.catch(() => undefined);
  }

  async run(plans: AgentPlan[], onReady: () => void): Promise<void> {
    const ending = await this.#work(plans, onReady).catch((error: unknown): Ending => {
      if (this.#stop.now.aborted) {
        return STOPPED;
      }
      console.error(error);
      return { state: "failed", reason: describeError(error) };
    });
    await this.#endTeam(ending);
  }

  async checkBeforeResume(): Promise<void> {
    const { claudeCommand } = loadConfig();
    await readClaudeVersion(claudeCommand, this.#stop.now);
    readSubscriptionToken();
    await this.#endOrphanProcesses();
  }

  async endOrphans(): Promise<void> {
    const agents = await this.#endOrphanProcesses();
    for (const { name, state } of agents) {
      if (state !== "dead") {
        this.#database.endAgent(name, "gone");
      }
    }
    await this.#endTeam(STOPPED);
  }

  async #endOrphanProcesses(): Promise<AgentRecord[]> {
    const agents = this.#database.read()?.agents ?? [];
    const leaders = await findAgentProcesses(agents.map(({ sessionId }) => sessionId));
    await Promise.all(leaders.map((leader) => new ProcessTree(leader).end()));
    using ranges = new PortRanges();
    for (const { name, state, firstPort } of agents) {
      if (state !== "gone" && firstPort !== null) {
        await ranges.endServersLeftOn(firstPort, agentFolder(this.#team, name).root);
      }
    }
    return agents;
  }

  async #endTeam(ending: Ending): Promise<void> {
    for (const agent of this.#database.read()?.agents ?? []) {
      if (isRunning(agent)) {
        this.#database.endAgent(agent.name, "gone");
      }
    }
    await this.#closeRepository(ending);
    try {
      await this.#save(await this.#closeReport(ending));
    } catch (error) {
      console.error("Could not make the report:", error);
    }
    this.#database.endTeam(ending.state, ending.state === "failed" ? ending.reason : null);
  }

  async #closeRepository(ending: Ending): Promise<void> {
    try {
      const { repository } = readManifest(this.#team);
      if (repository !== null) {
        await closeRepository(this.#team, repository, { keepClones: ending.state === "failed" });
      }
    } catch (error) {
      console.error("Could not close the repository:", error);
    }
  }

  async #save(report: Report): Promise<void> {
    try {
      const opened = this.#database.read()?.pullRequests ?? [];
      const complete = addPullRequests(report, opened);
      await saveReport(this.#team, readManifest(this.#team).name, complete);
    } catch (error) {
      console.error("Could not write the report:", error);
    }
  }

  async #closeReport(ending: Ending): Promise<Report> {
    const written = this.#report ?? readReport(this.#team);
    if (ending.state === "finished" && written !== undefined) {
      return written;
    }
    const reason = "reason" in ending ? ending.reason : ending.state;
    return written === undefined
      ? createDefaultReport(this.#team, this.#database.read()?.agents ?? [], reason)
      : { ...written, deviations: [...written.deviations, `The team ended early: ${reason}`] };
  }

  async #work(plans: AgentPlan[], onReady: () => void): Promise<Ending> {
    using board = new Board(this.#team.database);
    const { resumed, left } = await sortForResume(this.#team, this.#database, board);
    const newcomers = plans.filter(({ name }) => !resumed.some((agent) => agent.name === name));
    for (const { name } of newcomers) {
      if (!board.isAgent(name)) {
        board.addAgent(name);
      }
    }
    await using server = await BoardServer.start(board, this.#team.attachments);
    await saveOperatorAccess(this.#team.boardAccess, server.operatorAccess);
    onReady();
    const config = loadConfig();
    this.#database.setClaudeVersion(await readClaudeVersion(config.claudeCommand, this.#stop.now));
    const manifest = readManifest(this.#team);
    const limits = completeLimits(manifest, config);
    const { repository } = manifest;
    await using teamRepository =
      repository === null ? undefined : await TeamRepository.open(this.#team, repository, config);
    const onError = (error: unknown): void => this.#broken.reject(error);
    const roster = new Roster({
      team: this.#team,
      limits,
      config,
      database: this.#database,
      board,
      server,
      delivery: new Delivery(board, onError),
      repository: teamRepository,
      stop: this.#stop.now,
      onFinish: (report) => this.#acceptReport(report),
      onLeadDeath: (cause) => this.#leadDied.resolve(cause),
      onError,
    });
    if (this.#stop.afterWrapUp.aborted) {
      return STOPPED;
    }
    try {
      roster.announceLeft(left);
      await roster.start(newcomers);
      await roster.resume(resumed);
      const ending = await this.#waitForEnding(limits.hours);
      await this.#windDown(ending, roster, config);
      return ending;
    } finally {
      await roster.endAll();
    }
  }

  async #acceptReport(report: Report): Promise<void> {
    if (this.#report !== undefined) {
      throw new BoardError("You have already finished the team. It is ending now.");
    }
    this.#report = report;
    await this.#save(report);
    this.#finished.resolve();
  }

  async #waitForEnding(hours: number | null): Promise<Ending> {
    const ended = new AbortController();
    try {
      return await Promise.race([
        aborted(this.#stop.now).then(() => STOPPED),
        this.#finished.promise.then(() => FINISHED),
        aborted(this.#stop.afterWrapUp).then(() => STOPPED),
        ...(hours === null ? [] : [this.#runOutOfTime(hours, ended.signal)]),
        this.#leadDied.promise.then((cause): Ending => ({
          state: "failed",
          reason: `${LEAD} ended on its own: ${cause}`,
        })),
        this.#broken.promise,
      ]);
    } finally {
      ended.abort();
    }
  }

  async #runOutOfTime(hours: number, signal: AbortSignal): Promise<Ending> {
    const startedAt = this.#database.read()?.team.startedAt;
    const start = startedAt === undefined ? Date.now() : Date.parse(startedAt);
    await waitUntil(start + hours * HOUR_MS, signal);
    return OUT_OF_TIME;
  }

  async #windDown(ending: Ending, roster: Roster, config: Config): Promise<void> {
    if (ending.state === "failed" || this.#stop.now.aborted) {
      return;
    }
    const windingDown =
      ending.state === "finished"
        ? roster.finish()
        : roster.wrapUp(config.stopGraceSeconds * SECOND_MS);
    try {
      await Promise.race([windingDown, aborted(this.#stop.now), this.#broken.promise]);
    } catch (error) {
      if (!this.#stop.now.aborted) {
        console.error("The team could not wind down:", error);
      }
    }
  }
}
