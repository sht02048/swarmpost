import { randomUUID } from "node:crypto";

import type { Board } from "../board/board.ts";
import { BoardError } from "../board/board-error.ts";
import {
  type AgentTool,
  GENERAL,
  type Report,
  type RetireInput,
  type SpawnInput,
  type SpawnOutput,
  SUPERVISOR,
  type TeamLimits,
} from "../contract/index.ts";
import type { Delivery } from "../delivery/delivery.ts";
import { createUserMessage } from "../delivery/input.ts";
import type { AgentProcess } from "../runner/agent-process.ts";
import { NO_USAGE } from "../runner/usage.ts";
import type { BoardServer } from "../tools/board-server.ts";
import type { AgentActions } from "../tools/team-tools.ts";
import { AgentLauncher } from "./agent-launcher.ts";
import type { Config } from "./config.ts";
import { type AgentActivity, type AgentRecord, isRunning, type TeamDatabase } from "./database.ts";
import { describeDeath } from "./death-notice.ts";
import { type AgentFolder, agentFolder, type TeamFolder } from "./folder.ts";
import { IdleWatch } from "./idle-watch.ts";
import { LEAD } from "./lead.ts";
import { describeError } from "./operator-error.ts";
import { OutsideTools } from "./outside-tools.ts";
import { createCatchUp, type TeamMember } from "./prompts.ts";
import { MAX_RESTARTS, RestartLimit } from "./restart-limit.ts";
import { adviseOnLength, describeSoul, readFirstLine, toOneLine } from "./soul.ts";
import type { TeamRepository } from "./team-repository.ts";
import { MINUTE_MS, waitAtMost } from "./timer.ts";

const CATCH_UP_POSTS = 30;
const LAST_TURN_MS = 10_000;
const EVERY_AGENT_HAS: AgentTool[] = ["board"];
const ENDING = "The team is ending, so nobody can join.";
const STOPPING = "Stopping: commit and push what you have now, then stop";
const RESTARTED =
  "You were restarted. Check `git status` in your work folder first. For any command whose outcome is unknown, verify it by the time and content of its results, and rerun it if needed.";
const FINISHED = "Finished: lead has closed the team with a report. Stop now.";

export interface AgentPlan {
  name: string;
  soul: string;
  tools: AgentTool[];
  createFirstInput: (folder: AgentFolder) => string;
}

interface RunningAgent {
  name: string;
  sessionId: string;
  soulFirstLine: string;
  tools: AgentTool[];
  folder: AgentFolder;
  restarts: RestartLimit;
  process: AgentProcess;
  stopTools: AbortController;
  closed: Promise<void>;
}

type AgentIdentity = Pick<
  RunningAgent,
  "name" | "sessionId" | "soulFirstLine" | "tools" | "folder"
>;

interface Exit {
  cause: string;
  isCrash: boolean;
}

interface Departure {
  why: string;
  knownTo: string[];
}

export interface RosterServices {
  team: TeamFolder;
  limits: TeamLimits;
  config: Config;
  database: TeamDatabase;
  board: Board;
  server: BoardServer;
  delivery: Delivery;
  repository: TeamRepository | undefined;
  stop: AbortSignal;
  onFinish: (report: Report) => Promise<void>;
  onLeadDeath: (cause: string) => void;
  onError: (error: unknown) => void;
}

export class Roster {
  readonly #services: RosterServices;
  readonly #agents = new Map<string, RunningAgent>();
  readonly #departures = new Map<string, Departure>();
  readonly #spawning = new Set<Promise<SpawnOutput>>();
  readonly #idleWatch: IdleWatch;
  readonly #launcher: AgentLauncher;
  readonly #outsideTools: OutsideTools;
  #closed = false;
  #ending = false;

  constructor(services: RosterServices) {
    this.#services = services;
    this.#launcher = new AgentLauncher(services);
    this.#outsideTools = new OutsideTools({
      repository: services.repository,
      browserCommand: services.config.browserCommand,
      database: services.database,
    });
    this.#idleWatch = new IdleWatch(
      services.limits.idleMinutes * MINUTE_MS,
      () => this.#askLeadToFinish(),
      services.onError,
    );
  }

  async start(plans: AgentPlan[]): Promise<void> {
    const launched: [RunningAgent, AgentPlan][] = [];
    for (const plan of plans) {
      launched.push([await this.#launch(plan), plan]);
    }
    for (const [agent, plan] of launched) {
      this.#giveFirstInput(agent, plan.createFirstInput(agent.folder));
    }
  }

  async resume(records: AgentRecord[]): Promise<void> {
    const failures: string[] = [];
    for (const record of records) {
      try {
        await this.#resumeAgent(record);
      } catch (error) {
        if (record.name === LEAD || this.#isEnding()) {
          throw error;
        }
        await this.#services.server.dismiss(record.name);
        this.#launcher.releasePortsOf(record.name);
        this.#services.database.endAgent(record.name, "dead");
        failures.push(`${record.name} could not be brought back: ${describeError(error)}`);
      }
    }
    for (const failure of failures) {
      this.#services.board.post({ author: SUPERVISOR, to: [LEAD], body: failure.slice(0, 2_000) });
    }
  }

  async #resumeAgent({ name, sessionId, soulFirstLine, tools }: AgentRecord): Promise<void> {
    const folder = agentFolder(this.#services.team, name);
    await this.#services.repository?.reconnect(folder.work);
    const identity = { name, sessionId, soulFirstLine, tools, folder };
    this.#continueConversation(await this.#startProcess(identity, this.#createRestartLimit()));
  }

  announceLeft(names: string[]): void {
    for (const name of names) {
      this.#announce(`left: ${name} (it left just before the team was resumed)`, []);
    }
  }

  async finish(): Promise<void> {
    await this.#close(FINISHED, [LEAD]);
    await Promise.all(
      [...this.#agents.values()].map(({ process }) => process.finishTurn(LAST_TURN_MS)),
    );
  }

  async wrapUp(graceMs: number): Promise<void> {
    await this.#close(STOPPING, []);
    const everyoneLeft = Promise.all([...this.#agents.values()].map(({ closed }) => closed));
    await waitAtMost(graceMs, everyoneLeft, this.#services.stop);
  }

  async endAll(): Promise<void> {
    this.#ending = true;
    await this.#admitNobody();
    await Promise.all([...this.#agents.values()].map((agent) => this.#end(agent)));
    this.#launcher[Symbol.dispose]();
  }

  async #close(notice: string, alreadyKnownTo: string[]): Promise<void> {
    await this.#admitNobody();
    const present = [...this.#agents.keys()].filter((name) => !this.#departures.has(name));
    this.#announce(notice, alreadyKnownTo, present);
  }

  async #admitNobody(): Promise<void> {
    this.#closed = true;
    this.#idleWatch.stop();
    await Promise.allSettled(this.#spawning);
  }

  #askLeadToFinish(): void {
    const { board, limits } = this.#services;
    board.post({
      author: SUPERVISOR,
      to: [LEAD],
      body: `Everyone has been idle for ${limits.idleMinutes} minutes. Finish with a report, or post the next work.`,
    });
  }

  async #finishAsLead(report: Report): Promise<string> {
    const { onFinish, team } = this.#services;
    await onFinish(report);
    return team.reportText;
  }

  async #spawn({ name, soul, tools }: SpawnInput): Promise<SpawnOutput> {
    this.#checkPlace(name);
    this.#outsideTools.check(tools);
    const { team, board } = this.#services;
    const agent = await this.#launch({ name, soul, tools });
    this.#announce(`joined: ${name} — ${describeSoul(soul)}`, [LEAD]);
    board.addAgent(name);
    const recent = board.recentPosts(name, CATCH_UP_POSTS);
    this.#giveFirstInput(agent, createCatchUp(team, agent.folder, this.#peersOf(name), recent));
    const advice = adviseOnLength(soul);
    return advice === undefined ? { name } : { name, advice };
  }

  async #trackSpawn(request: SpawnInput): Promise<SpawnOutput> {
    const spawning = this.#spawn(request);
    this.#spawning.add(spawning);
    try {
      return await spawning;
    } finally {
      this.#spawning.delete(spawning);
    }
  }

  async #retire({ name, reason }: RetireInput): Promise<void> {
    if (name === LEAD) {
      throw new BoardError("You cannot retire lead. It stays until the team ends.");
    }
    const agent = this.#agents.get(name);
    if (agent === undefined) {
      throw new BoardError(`There is no running agent named ${name}.`);
    }
    this.#depart(name, { why: `retired: ${reason}`, knownTo: [LEAD] });
    await this.#end(agent);
  }

  #leave(name: string, summary: string): void {
    if (name === LEAD) {
      throw new BoardError("Lead cannot leave. It stays until the team ends.");
    }
    const agent = this.#agents.get(name);
    if (agent === undefined || this.#departures.has(name)) {
      return;
    }
    this.#depart(name, { why: `done: ${summary}`, knownTo: [] });
    agent.process
      .finishTurn(LAST_TURN_MS)
      .then(() => this.#end(agent))
      .catch(this.#services.onError);
  }

  #depart(name: string, departure: Departure): void {
    if (this.#departures.has(name)) {
      return;
    }
    this.#departures.set(name, departure);
    this.#services.delivery.detach(name);
    this.#services.board.removeAgent(name);
  }

  #peersOf(name: string): TeamMember[] {
    return [...this.#agents.values()].filter(
      (peer) => peer.name !== name && !this.#departures.has(peer.name),
    );
  }

  #actionsOf({ name, tools, folder }: AgentIdentity, signal: AbortSignal): AgentActions {
    return {
      leave: (summary) => this.#leave(name, summary),
      ...this.#outsideTools.actionsOf({ name, tools, directory: folder.work, signal }),
      ...(name === LEAD
        ? {
            asLead: {
              spawn: (request) => this.#trackSpawn(request),
              retire: (request) => this.#retire(request),
              finish: (report) => this.#finishAsLead(report),
            },
          }
        : {}),
    };
  }

  #checkPlace(name: string): void {
    if (this.#closed) {
      throw new BoardError(ENDING);
    }
    const { database, limits } = this.#services;
    const agents = database.read()?.agents ?? [];
    if (agents.some((agent) => agent.name === name)) {
      throw new BoardError(
        `The name ${name} was used before. Names are never used twice, even after an agent has left. Choose another name.`,
      );
    }
    if (agents.length >= limits.maxTotal) {
      throw new BoardError(
        `The team has made ${agents.length} agents, lead included, and its limit is ${limits.maxTotal} in total. Nobody can join any more, so give the work to the agents that are there.`,
      );
    }
    const running = agents.filter(
      (agent) => agent.name !== LEAD && (isRunning(agent) || this.#agents.has(agent.name)),
    ).length;
    if (running >= limits.maxAgents) {
      throw new BoardError(
        `The team has ${running} agents besides lead, and its limit is ${limits.maxAgents} at once. Retire one, or wait until one is done.`,
      );
    }
  }

  #announce(body: string, alreadyKnownTo: string[], to: string[] = []): void {
    this.#services.board.post({ author: SUPERVISOR, room: GENERAL, to, body, alreadyKnownTo });
  }

  #updateTeamState(): void {
    const state = this.#services.database.updateTeamState();
    if (!this.#closed) {
      this.#idleWatch.update(state === "idle");
    }
  }

  #giveFirstInput(agent: RunningAgent, input: string): void {
    this.#services.database.setFirstInput(agent.name, input);
    this.#giveInput(agent, input);
  }

  #continueConversation(agent: RunningAgent): void {
    this.#giveInput(agent, this.#recordOf(agent.name)?.firstInput ?? RESTARTED);
  }

  #giveInput({ name, process }: RunningAgent, input: string): void {
    const { delivery, onError } = this.#services;
    process.send(createUserMessage(input)).then((delivered) => {
      if (delivered && !this.#departures.has(name)) {
        delivery.attach(name, process);
      }
    }, onError);
  }

  #recordOf(name: string): AgentRecord | undefined {
    return this.#services.database.read()?.agents.find((agent) => agent.name === name);
  }

  #createRestartLimit(): RestartLimit {
    return new RestartLimit(this.#services.config.restartWindowMinutes * MINUTE_MS);
  }

  async #launch(plan: Omit<AgentPlan, "createFirstInput">): Promise<RunningAgent> {
    const { team, database, server } = this.#services;
    const { name, soul } = plan;
    const identity: AgentIdentity = {
      name,
      sessionId: randomUUID(),
      soulFirstLine: readFirstLine(soul),
      tools: [...new Set([...EVERY_AGENT_HAS, ...plan.tools])],
      folder: agentFolder(team, name),
    };
    database.addAgent(identity);
    try {
      await this.#launcher.createFolder(identity.folder, plan);
      return await this.#startProcess(identity, this.#createRestartLimit());
    } catch (error) {
      await server.dismiss(name);
      this.#launcher.releasePortsOf(name);
      database.removeAgent(name);
      throw error;
    }
  }

  async #startProcess(identity: AgentIdentity, restarts: RestartLimit): Promise<RunningAgent> {
    const running = await this.#runProcess(identity);
    if (running === undefined) {
      throw new BoardError(ENDING);
    }
    const agent = { ...identity, ...running, restarts, closed: Promise.resolve() };
    this.#agents.set(agent.name, agent);
    agent.closed = this.#keepAlive(agent);
    agent.closed.catch(this.#services.onError);
    return agent;
  }

  async #runProcess(
    identity: AgentIdentity,
  ): Promise<Pick<RunningAgent, "process" | "stopTools"> | undefined> {
    const { database, delivery, onError } = this.#services;
    const { name, tools, folder, sessionId } = identity;
    const record = this.#recordOf(name);
    const stopTools = new AbortController();
    database.reviveAgent(name);
    let hasAnswered = false;
    const process = await this.#launcher.start({
      name,
      tools,
      folder,
      sessionId,
      isNewConversation: record?.conversationStarted !== true,
      earlierUsage: record ?? NO_USAGE,
      actions: this.#actionsOf(identity, stopTools.signal),
      isStillWanted: () => !this.#closed && !this.#isEnding() && !this.#departures.has(name),
      handlers: {
        onActivity: (activity) => this.#recordActivity(name, activity),
        onOutput: () => {
          try {
            if (!hasAnswered) {
              database.startConversation(name);
              hasAnswered = true;
            }
            delivery.confirm(name);
          } catch (error) {
            onError(error);
          }
        },
        onError,
      },
    });
    if (process === undefined) {
      return undefined;
    }
    return { process, stopTools };
  }

  async #keepAlive(agent: RunningAgent): Promise<void> {
    let exit = await this.#closeAfterExit(agent);
    while (exit.isCrash && this.#mayRestart(agent)) {
      const failure = await this.#restart(agent, exit.cause);
      exit = failure ?? (await this.#closeAfterExit(agent));
    }
    await this.#part(agent, exit);
  }

  #mayRestart({ name, restarts }: RunningAgent): boolean {
    return !this.#closed && !this.#departures.has(name) && restarts.allowOne();
  }

  async #restart(agent: RunningAgent, cause: string): Promise<Exit | undefined> {
    const { name } = agent;
    this.#services.database.endAgent(name, "dead");
    console.error(`${new Date().toISOString()} ${name} died (${cause}) and is restarted`);
    try {
      const running = await this.#runProcess(agent);
      if (running === undefined) {
        await this.#services.server.dismiss(name);
        return { cause, isCrash: !this.#departures.has(name) };
      }
      Object.assign(agent, running);
      if (this.#isEnding() || this.#departures.has(name)) {
        await running.process.end();
      }
      this.#continueConversation(agent);
      return undefined;
    } catch (error) {
      await this.#services.server.dismiss(name);
      return { cause: `it could not be restarted: ${describeError(error)}`, isCrash: true };
    }
  }

  async #closeAfterExit({ name, process, stopTools }: RunningAgent): Promise<Exit> {
    const { server, delivery } = this.#services;
    const cause = await process.exited;
    const isCrash = !this.#isEnding() && !this.#departures.has(name);
    delivery.detach(name);
    stopTools.abort();
    await server.dismiss(name);
    await process.end();
    await this.#launcher.endServersOf(name);
    return { cause, isCrash };
  }

  #isEnding(): boolean {
    return this.#ending || this.#services.stop.aborted;
  }

  async #part(agent: RunningAgent, { cause, isCrash }: Exit): Promise<void> {
    const { name } = agent;
    const departure = this.#departures.get(name);
    const isDead = isCrash && departure === undefined && !this.#isEnding();
    this.#services.database.endAgent(name, isDead ? "dead" : "gone");
    this.#launcher.releasePortsOf(name);
    this.#agents.delete(name);
    if (this.#isEnding()) {
      return;
    }
    this.#updateTeamState();
    const { why, knownTo } =
      departure === undefined || isCrash ? { why: `dead: ${cause}`, knownTo: [] } : departure;
    this.#announce(`left: ${name} (${toOneLine(why)})`, knownTo);
    if (isDead && !this.#closed) {
      await this.#reportDeath(agent, cause);
    }
  }

  async #reportDeath({ name, folder, process }: RunningAgent, cause: string): Promise<void> {
    const { board, config, team, onLeadDeath } = this.#services;
    if (name === LEAD) {
      onLeadDeath(cause);
      return;
    }
    const body = await describeDeath({
      name,
      cause,
      errorLog: folder.errorLog,
      errorLogStart: process.errorLogStart,
      plan: team.plan,
      restarts: `it was restarted ${MAX_RESTARTS} times within ${config.restartWindowMinutes} minutes`,
    });
    if (!this.#isEnding()) {
      board.post({ author: SUPERVISOR, to: [LEAD], body });
    }
  }

  async #end(agent: RunningAgent): Promise<void> {
    await agent.process.end();
    await agent.closed;
  }

  #recordActivity(name: string, activity: AgentActivity): void {
    const { database, onError } = this.#services;
    try {
      database.setAgentActivity(name, activity);
      if (activity.currentTool !== null) {
        this.#idleWatch.noteWork();
      }
      this.#updateTeamState();
    } catch (error) {
      onError(error);
    }
  }
}
