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
import { AgentProcess } from "../runner/agent-process.ts";
import { readSubscriptionToken } from "../runner/subscription-token.ts";
import { createAgentEnvironment } from "../sandbox/environment.ts";
import type { BoardServer } from "../tools/board-server.ts";
import type { GitHubActions } from "../tools/github-tools.ts";
import type { AgentActions } from "../tools/team-tools.ts";
import { writeAgentFiles } from "./agent-files.ts";
import type { Config } from "./config.ts";
import { type AgentActivity, isRunning, type TeamDatabase } from "./database.ts";
import { type AgentFolder, agentFolder, type TeamFolder } from "./folder.ts";
import { IdleWatch } from "./idle-watch.ts";
import { LEAD } from "./lead.ts";
import { createCatchUp } from "./prompts.ts";
import { adviseOnLength, describeSoul, readFirstLine, toOneLine } from "./soul.ts";
import type { TeamRepository } from "./team-repository.ts";
import { MINUTE_MS, waitAtMost } from "./timer.ts";

const CATCH_UP_POSTS = 30;
const LAST_TURN_MS = 10_000;
const EVERY_AGENT_HAS: AgentTool[] = ["board"];
const ENDING = "The team is ending, so nobody can join.";
const STOPPING = "Stopping: commit and push what you have now, then stop";
const FINISHED = "Finished: lead has closed the team with a report. Stop now.";

export interface AgentPlan {
  name: string;
  soul: string;
  tools: AgentTool[];
  createFirstInput: (folder: AgentFolder) => string;
}

export interface RunningAgent {
  plan: AgentPlan;
  folder: AgentFolder;
  process: AgentProcess;
  closed: Promise<void>;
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
  onError: (error: unknown) => void;
}

export class Roster {
  readonly #services: RosterServices;
  readonly #agents = new Map<string, RunningAgent>();
  readonly #departures = new Map<string, Departure>();
  readonly #spawning = new Set<Promise<SpawnOutput>>();
  readonly #idleWatch: IdleWatch;
  #closed = false;
  #ending = false;

  constructor(services: RosterServices) {
    this.#services = services;
    this.#idleWatch = new IdleWatch(
      services.config.idleMinutes * MINUTE_MS,
      () => this.#askLeadToFinish(),
      services.onError,
    );
  }

  async start(plans: AgentPlan[]): Promise<RunningAgent[]> {
    const agents: RunningAgent[] = [];
    for (const plan of plans) {
      agents.push(await this.#launch(plan));
    }
    for (const agent of agents) {
      this.#giveFirstInput(agent);
    }
    return agents;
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
    const { board, config } = this.#services;
    board.post({
      author: SUPERVISOR,
      to: [LEAD],
      body: `Everyone has been idle for ${config.idleMinutes} minutes. Finish with a report, or post the next work.`,
    });
  }

  async #finishAsLead(report: Report): Promise<string> {
    const { onFinish, team } = this.#services;
    await onFinish(report);
    return team.reportText;
  }

  async #spawn({ name, soul, tools }: SpawnInput): Promise<SpawnOutput> {
    this.#checkPlace(name);
    if (tools.includes("github") && this.#services.repository === undefined) {
      throw new BoardError("This team has no repository, so no agent can have github.");
    }
    const { team, board } = this.#services;
    const agent = await this.#launch({
      name,
      soul,
      tools,
      createFirstInput: (folder) =>
        createCatchUp(team, folder, this.#peersOf(name), board.recentPosts(name, CATCH_UP_POSTS)),
    });
    this.#announce(`joined: ${name} — ${describeSoul(soul)}`, [LEAD]);
    board.addAgent(name);
    this.#giveFirstInput(agent);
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

  #peersOf(name: string): AgentPlan[] {
    return [...this.#agents.values()]
      .map(({ plan }) => plan)
      .filter((peer) => peer.name !== name && !this.#departures.has(peer.name));
  }

  #actionsOf({ name, tools }: AgentPlan): AgentActions {
    const { repository } = this.#services;
    return {
      leave: (summary) => this.#leave(name, summary),
      ...(repository !== undefined && tools.includes("github")
        ? { onGitHub: this.#githubActionsOf(name, repository) }
        : {}),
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

  #githubActionsOf(name: string, { github }: TeamRepository): GitHubActions {
    return {
      push: ({ branch }) => github.push(branch),
      openPr: (request) =>
        github.openPr(request, (url) =>
          this.#services.database.addPullRequest(url, request.branch, name),
        ),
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
    const running = agents.filter((agent) => agent.name !== LEAD && isRunning(agent)).length;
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

  #giveFirstInput({ plan, folder, process }: RunningAgent): void {
    const { delivery, onError } = this.#services;
    process.send(createUserMessage(plan.createFirstInput(folder))).then((delivered) => {
      if (delivered && !this.#departures.has(plan.name)) {
        delivery.attach(plan.name, process);
      }
    }, onError);
  }

  async #launch(plan: AgentPlan): Promise<RunningAgent> {
    const { database, server } = this.#services;
    const { name, soul } = plan;
    const sessionId = randomUUID();
    database.addAgent({
      name,
      sessionId,
      soulFirstLine: readFirstLine(soul),
      tools: [...new Set([...EVERY_AGENT_HAS, ...plan.tools])],
    });
    try {
      const agent = await this.#startProcess(plan, sessionId);
      this.#agents.set(name, agent);
      return agent;
    } catch (error) {
      await server.dismiss(name);
      database.removeAgent(name);
      throw error;
    }
  }

  async #startProcess(plan: AgentPlan, sessionId: string): Promise<RunningAgent> {
    const { team, config, server, repository } = this.#services;
    const { name, soul } = plan;
    const folder = agentFolder(team, name);
    const token = readSubscriptionToken();
    await writeAgentFiles(team, folder, {
      name,
      soul,
      boardUrl: server.mcpUrl,
      boardToken: server.admit(name, this.#actionsOf(plan)),
      allowedDomains: config.allowedDomains,
      repository,
    });
    await repository?.clone(folder.work);
    if (this.#closed) {
      throw new BoardError(ENDING);
    }
    const process = new AgentProcess(
      {
        command: config.claudeCommand,
        sessionId,
        folder,
        environment: createAgentEnvironment(folder.temporary, token),
      },
      (activity) => this.#recordActivity(name, activity),
    );
    const closed = this.#closeAfterExit(name, process);
    closed.catch(this.#services.onError);
    return { plan, folder, process, closed };
  }

  async #closeAfterExit(name: string, process: AgentProcess): Promise<void> {
    const { database, server, delivery, stop } = this.#services;
    const cause = await process.exited;
    const stopped = this.#ending || stop.aborted;
    const crashed = !this.#departures.has(name);
    delivery.detach(name);
    await server.dismiss(name);
    await process.end();
    const departure = this.#departures.get(name);
    database.endAgent(name, stopped || departure !== undefined ? "gone" : "dead");
    this.#agents.delete(name);
    if (stopped || this.#ending) {
      return;
    }
    this.#updateTeamState();
    const { why, knownTo } =
      departure === undefined || crashed ? { why: `dead: ${cause}`, knownTo: [] } : departure;
    this.#announce(`left: ${name} (${toOneLine(why)})`, knownTo);
  }

  async #end({ process, closed }: RunningAgent): Promise<void> {
    await process.end();
    await closed;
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
