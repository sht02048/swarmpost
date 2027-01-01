import { rm } from "node:fs/promises";
import { join } from "node:path";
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
import { createHub } from "../hub/repository.ts";
import { type SayRequest, sendAsHuman } from "../tools/operator-access.ts";
import type { Config } from "./config.ts";
import { isRunning, readTeamDatabase, type TeamSnapshot } from "./database.ts";
import {
  checkNameIsFree,
  completeLimits,
  createTeamFolder,
  deleteTeamFolder,
  findTeamFolder,
  listTeamNames,
  type NewTeam,
  readManifest,
  reserveDraftFolder,
  type TeamFolder,
} from "./folder.ts";
import { LEAD } from "./lead.ts";
import { hasErrorCode, OperatorError } from "./operator-error.ts";
import { readReport } from "./report.ts";
import { CLOSE_REPOSITORY_MS } from "./team-repository.ts";
import { launchSupervisor, STOP_NOW_SIGNAL, WRAP_UP_SIGNAL } from "./supervisor-launch.ts";
import { isSupervisorLockHeld } from "./supervisor-lock.ts";

const STOP_TIMEOUT_MS = 15_000;
const STOP_POLL_MS = 50;
const END_POLL_MS = 250;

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

export async function createTeam(teamsDir: string, team: NewTeam): Promise<void> {
  if (team.repository === null) {
    createTeamFolder(teamsDir, team, undefined);
    return;
  }
  checkNameIsFree(teamsDir, team.name);
  const draft = reserveDraftFolder(teamsDir);
  try {
    const hub = join(draft, "hub.git");
    await createHub(hub, team.repository);
    createTeamFolder(teamsDir, team, hub);
  } finally {
    await rm(draft, { recursive: true, force: true });
  }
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
      `Team ${name} was already started, but its supervisor is missing. Bring it back with: swarmpost resume ${name}. Or end it with: swarmpost stop ${name} --now`,
    );
  }
  if (snapshot !== undefined) {
    throw new OperatorError(`Team ${name} has already ended (${snapshot.team.state}).`);
  }
  await launchSupervisor(team, "run");
  return readTeam(team).snapshot?.team.state ?? "starting";
}

export async function resumeTeam(teamsDir: string, name: string): Promise<TeamState> {
  const team = requireTeam(teamsDir, name);
  const { snapshot, supervisor } = readTeam(team);
  if (snapshot === undefined) {
    throw new OperatorError(
      `Team ${name} has not been started. Start it with: swarmpost start ${name}`,
    );
  }
  if (supervisor === "running") {
    throw new OperatorError(`Team ${name} is already running.`);
  }
  if (supervisor === "none") {
    throw new OperatorError(`Team ${name} has already ended (${snapshot.team.state}).`);
  }
  if (readReport(team) !== undefined) {
    throw new OperatorError(
      `Team ${name} already has its report, so there is nothing left to do. End it with: swarmpost stop ${name}`,
    );
  }
  if (snapshot.agents.some((agent) => agent.name === LEAD && agent.state === "gone")) {
    throw new OperatorError(
      `Team ${name} was already ending when its supervisor died. End it with: swarmpost stop ${name}`,
    );
  }
  await launchSupervisor(team, "resume");
  return readTeam(team).snapshot?.team.state ?? "starting";
}

export function readStatus(config: Config, name: string): StatusOutput {
  const team = requireTeam(config.teamsDir, name);
  const manifest = readManifest(team);
  const { snapshot, supervisor } = readTeam(team);
  const agents = snapshot?.agents ?? [];
  const lastSeq = readLastSeq(team.database);
  const report = readReport(team);
  const { repository } = manifest;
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
      limits: completeLimits(manifest, config),
      runningAgents: agents.filter(isRunning).length,
      totalAgents: agents.length,
      ...(repository === null
        ? {}
        : {
            repo: repository.address,
            baseBranch: repository.baseBranch,
            teamBranch: repository.teamBranch,
            openPrs: snapshot?.pullRequests ?? [],
          }),
      ...(lastSeq === undefined ? {} : { lastSeq }),
      ...(report === undefined ? {} : { report }),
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

export async function waitForEnd(config: Config, name: string): Promise<StatusOutput> {
  const team = requireTeam(config.teamsDir, name);
  for (;;) {
    const { snapshot, supervisor } = readTeam(team);
    if (snapshot === undefined) {
      throw new OperatorError(`Team ${name} has not been started.`);
    }
    if (supervisor === "missing") {
      throw new OperatorError(
        `The supervisor of team ${name} is missing, so the team does not end on its own. Bring it back with: swarmpost resume ${name}. Or end it with: swarmpost stop ${name}`,
      );
    }
    if (supervisor === "none") {
      await waitUntilSupervisorEnds(team, name, STOP_TIMEOUT_MS);
      return readStatus(config, name);
    }
    await delay(END_POLL_MS);
  }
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

async function waitUntilSupervisorEnds(
  team: TeamFolder,
  name: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isSupervisorLockHeld(team.supervisorLock)) {
    if (Date.now() > deadline) {
      throw new OperatorError(`Team ${name} did not stop in time. See ${team.supervisorLog}`);
    }
    await delay(STOP_POLL_MS);
  }
}

function signalSupervisor(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!hasErrorCode(error, "ESRCH")) {
      throw error;
    }
  }
}

export interface WrapUp {
  graceMs: number;
  onStart: () => void;
}

export async function stopTeam(
  teamsDir: string,
  name: string,
  wrapUp: WrapUp | null,
): Promise<TeamState> {
  const team = requireTeam(teamsDir, name);
  const { snapshot, supervisor } = readTeam(team);
  if (snapshot === undefined) {
    throw new OperatorError(`Team ${name} has not been started.`);
  }
  if (supervisor === "none") {
    throw new OperatorError(`Team ${name} has already ended (${snapshot.team.state}).`);
  }
  if (supervisor === "running") {
    signalSupervisor(
      snapshot.team.supervisorPid,
      wrapUp === null ? STOP_NOW_SIGNAL : WRAP_UP_SIGNAL,
    );
    wrapUp?.onStart();
  } else {
    await launchSupervisor(team, "end-orphans");
  }
  const closeMs = readManifest(team).repository === null ? 0 : CLOSE_REPOSITORY_MS;
  await waitUntilSupervisorEnds(team, name, STOP_TIMEOUT_MS + closeMs + (wrapUp?.graceMs ?? 0));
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
