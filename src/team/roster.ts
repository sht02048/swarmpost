import { randomUUID } from "node:crypto";

import type { Board } from "../board/board.ts";
import { BoardError } from "../board/board-error.ts";
import {
  type AgentTool,
  GENERAL,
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
import type { AgentActions } from "../tools/team-tools.ts";
import { writeAgentFiles } from "./agent-files.ts";
import type { Config } from "./config.ts";
import { type AgentActivity, isRunning, type TeamDatabase } from "./database.ts";
import { type AgentFolder, agentFolder, type TeamFolder } from "./folder.ts";
import { LEAD } from "./lead.ts";
import { createCatchUp } from "./prompts.ts";
import { adviseOnLength, describeSoul, readFirstLine, toOneLine } from "./soul.ts";

const CATCH_UP_POSTS = 30;
const LAST_TURN_MS = 10_000;
const EVERY_AGENT_HAS: AgentTool[] = ["board"];
const ENDING = "The team is ending, so nobody can join.";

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
  stop: AbortSignal;
  onError: (error: unknown) => void;
}

export class Roster {
  readonly #services: RosterServices;
  readonly #agents = new Map<string, RunningAgent>();
  readonly #departures = new Map<string, Departure>();
  readonly #spawning = new Set<Promise<SpawnOutput>>();
  #ending = false;

  constructor(services: RosterServices) {
    this.#services = services;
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

  async endAll(): Promise<void> {
    this.#ending = true;
    await Promise.allSettled(this.#spawning);
    await Promise.all([...this.#agents.values()].map((agent) => this.#end(agent)));
  }

  async #spawn({ name, soul, tools }: SpawnInput): Promise<SpawnOutput> {
    this.#checkPlace(name);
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

  #actionsOf(name: string): AgentActions {
    return {
      leave: (summary) => this.#leave(name, summary),
      ...(name === LEAD
        ? {
            asLead: {
              spawn: (request) => this.#trackSpawn(request),
              retire: (request) => this.#retire(request),
            },
          }
        : {}),
    };
  }

  #checkPlace(name: string): void {
    if (this.#ending) {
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

  #announce(body: string, alreadyKnownTo: string[]): void {
    this.#services.board.post({ author: SUPERVISOR, room: GENERAL, body, alreadyKnownTo });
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
    const { team, config, server } = this.#services;
    const { name, soul } = plan;
    const folder = agentFolder(team, name);
    const token = readSubscriptionToken();
    await writeAgentFiles(team, folder, {
      name,
      soul,
      boardUrl: server.mcpUrl,
      boardToken: server.admit(name, this.#actionsOf(name)),
      allowedDomains: config.allowedDomains,
    });
    if (this.#ending) {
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
    database.updateTeamState();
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
      database.updateTeamState();
    } catch (error) {
      onError(error);
    }
  }
}
