import { setTimeout as delay } from "node:timers/promises";

import { readBoard, readLastSeq } from "../board/tables.ts";
import type {
  ChatOutput,
  ListOutput,
  Posted,
  StatusOutput,
  SupervisorState,
  TeamState,
} from "../contract/index.ts";
import { protocol } from "../contract/index.ts";
import { type SayRequest, sendAsHuman } from "../tools/operator-access.ts";
import { readTeamDatabase, type TeamSnapshot } from "./database.ts";
import {
  createTeamFolder,
  deleteTeamFolder,
  findTeamFolder,
  listTeamNames,
  type NewTeam,
  readManifest,
  type TeamFolder,
} from "./folder.ts";
import { hasErrorCode, OperatorError } from "./operator-error.ts";
import { launchSupervisor } from "./supervisor-launch.ts";
import { isSupervisorLockHeld } from "./supervisor-lock.ts";

const STOP_TIMEOUT_MS = 15_000;
const STOP_POLL_MS = 50;

function requireTeam(teamsDir: string, name: string): TeamFolder {
  const team = findTeamFolder(teamsDir, name);
  if (team === undefined) {
    throw new OperatorError(`There is no team named ${name}.`);
  }
  return team;
}

function hasEnded(state: TeamState): boolean {
  switch (state) {
    case "finished":
    case "stopped":
    case "failed":
      return true;
    case "starting":
    case "working":
    case "idle":
      return false;
    default:
      return state satisfies never;
  }
}

interface TeamView {
  snapshot: TeamSnapshot | undefined;
  supervisor: SupervisorState;
}

function readTeam(team: TeamFolder): TeamView {
  const running = isSupervisorLockHeld(team.supervisorLock);
  const snapshot = readTeamDatabase(team.database);
  if (snapshot === undefined || hasEnded(snapshot.team.state)) {
    return { snapshot, supervisor: "none" };
  }
  return { snapshot, supervisor: running ? "running" : "missing" };
}

export function createTeam(teamsDir: string, team: NewTeam): void {
  createTeamFolder(teamsDir, team);
}

export function pickTeamName(teamsDir: string, wanted: string): string {
  const taken = new Set(listTeamNames(teamsDir));
  let name = wanted;
  for (let number = 2; taken.has(name); number += 1) {
    name = `${wanted}-${number}`;
  }
  return name;
}

export async function startTeam(teamsDir: string, name: string): Promise<TeamState> {
  const team = requireTeam(teamsDir, name);
  const { snapshot, supervisor } = readTeam(team);
  if (supervisor === "running") {
    throw new OperatorError(`Team ${name} is already running.`);
  }
  if (supervisor === "missing") {
    throw new OperatorError(
      `Team ${name} was already started, but its supervisor is missing. End it with: swarmpost stop ${name} --now`,
    );
  }
  if (snapshot !== undefined) {
    throw new OperatorError(`Team ${name} has already ended (${snapshot.team.state}).`);
  }
  await launchSupervisor(team, "run");
  return readTeam(team).snapshot?.team.state ?? "starting";
}

export function readStatus(teamsDir: string, name: string): StatusOutput {
  const team = requireTeam(teamsDir, name);
  const manifest = readManifest(team);
  const { snapshot, supervisor } = readTeam(team);
  const agents = snapshot?.agents ?? [];
  const lastSeq = readLastSeq(team.database);
  return {
    protocol,
    team: {
      name,
      ref: manifest.ref,
      state: snapshot?.team.state ?? "starting",
      failure: snapshot?.team.failure ?? null,
      supervisor,
      startedAt: snapshot?.team.startedAt ?? null,
      endedAt: snapshot?.team.endedAt ?? null,
      spec: team.spec,
      claudeVersion: snapshot?.team.claudeVersion ?? null,
      limits: manifest.limits,
      runningAgents: agents.filter(({ state }) => state === "working" || state === "idle").length,
      totalAgents: agents.length,
      ...(lastSeq === undefined ? {} : { lastSeq }),
    },
    agents: agents.map((agent) => ({
      name: agent.name,
      soulFirstLine: agent.soulFirstLine,
      tools: agent.tools,
      state: agent.state,
      currentTool: agent.currentTool,
      lastActivityAt: agent.lastActivityAt,
      costUsd: agent.costUsd,
      tokens: agent.tokens,
    })),
  };
}

export function readChat(teamsDir: string, name: string, after: number): ChatOutput {
  const board = readBoard(requireTeam(teamsDir, name).database, after);
  return { protocol, posts: board?.posts ?? [], rooms: board?.rooms ?? [] };
}

export async function sayToTeam(
  teamsDir: string,
  name: string,
  request: SayRequest,
): Promise<Posted> {
  const team = requireTeam(teamsDir, name);
  if (readTeam(team).supervisor !== "running") {
    throw new OperatorError(`Team ${name} is not running, so nobody would get this.`);
  }
  const answer = await sendAsHuman(team.boardAccess, request);
  if ("error" in answer) {
    throw new OperatorError(answer.error);
  }
  return answer;
}

export function listTeams(teamsDir: string): ListOutput {
  return {
    protocol,
    teams: listTeamNames(teamsDir).flatMap((name) => {
      const team = findTeamFolder(teamsDir, name);
      if (team === undefined) {
        return [];
      }
      const record = readTeamDatabase(team.database)?.team;
      return [
        {
          name,
          ref: readManifest(team).ref,
          state: record?.state ?? "starting",
          startedAt: record?.startedAt ?? null,
        },
      ];
    }),
  };
}

async function waitUntilSupervisorEnds(team: TeamFolder, name: string): Promise<void> {
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (isSupervisorLockHeld(team.supervisorLock)) {
    if (Date.now() > deadline) {
      throw new OperatorError(`Team ${name} did not stop in time. See ${team.supervisorLog}`);
    }
    await delay(STOP_POLL_MS);
  }
}

function askToStop(supervisorPid: number): void {
  try {
    process.kill(supervisorPid, "SIGTERM");
  } catch (error) {
    if (!hasErrorCode(error, "ESRCH")) {
      throw error;
    }
  }
}

export async function stopTeamNow(teamsDir: string, name: string): Promise<TeamState> {
  const team = requireTeam(teamsDir, name);
  const { snapshot, supervisor } = readTeam(team);
  if (snapshot === undefined) {
    throw new OperatorError(`Team ${name} has not been started.`);
  }
  if (supervisor === "none") {
    throw new OperatorError(`Team ${name} has already ended (${snapshot.team.state}).`);
  }
  if (supervisor === "running") {
    askToStop(snapshot.team.supervisorPid);
  } else {
    await launchSupervisor(team, "end-orphans");
  }
  await waitUntilSupervisorEnds(team, name);
  const state = readTeamDatabase(team.database)?.team.state;
  if (state === undefined || !hasEnded(state)) {
    throw new OperatorError(
      `The supervisor of team ${name} ended before it stopped the team. See ${team.supervisorLog}`,
    );
  }
  return state;
}

export function cleanTeam(teamsDir: string, name: string): void {
  const team = requireTeam(teamsDir, name);
  if (readTeam(team).supervisor !== "none" || isSupervisorLockHeld(team.supervisorLock)) {
    throw new OperatorError(
      `Team ${name} has not ended. End it first with: swarmpost stop ${name} --now`,
    );
  }
  deleteTeamFolder(team);
}
