import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { teamLimitsSchema, type TeamLimits, teamNameSchema } from "../contract/index.ts";
import { type Repository, repositorySchema } from "../hub/repository.ts";
import type { Config } from "./config.ts";
import { hasErrorCode, OperatorError } from "./operator-error.ts";

const DRAFT_PREFIX = ".draft-";

const manifestSchema = z.object({
  name: teamNameSchema,
  ref: z.string().nullable(),
  limits: z.looseObject({}),
  repository: repositorySchema.nullable().default(null),
  createdAt: z.iso.datetime(),
});

export type TeamManifest = z.infer<typeof manifestSchema>;

export interface TeamFolder {
  root: string;
  manifest: string;
  spec: string;
  report: string;
  reportText: string;
  shared: string;
  plan: string;
  attachments: string;
  hub: string;
  agents: string;
  logs: string;
  supervisorLog: string;
  state: string;
  database: string;
  boardAccess: string;
  supervisorLock: string;
}

export interface AgentFolder {
  root: string;
  work: string;
  temporary: string;
  settings: string;
  mcpConfig: string;
  systemPrompt: string;
  inputLog: string;
  errorLog: string;
}

export interface NewTeam {
  name: string;
  spec: string;
  ref: string | null;
  limits: TeamLimits;
  repository: Repository | null;
}

export function openTeamFolder(root: string): TeamFolder {
  const shared = join(root, "shared");
  const logs = join(root, "logs");
  const state = join(root, "state");
  return {
    root,
    manifest: join(root, "team.json"),
    spec: join(root, "spec.md"),
    report: join(root, "report.json"),
    reportText: join(root, "report.md"),
    shared,
    plan: join(shared, "PLAN.md"),
    attachments: join(shared, "attachments"),
    hub: join(root, "hub.git"),
    agents: join(root, "agents"),
    logs,
    supervisorLog: join(logs, "supervisor.log"),
    state,
    database: join(state, "team.db"),
    boardAccess: join(state, "board-access.json"),
    supervisorLock: join(state, "supervisor.lock"),
  };
}

export function agentFolder(team: TeamFolder, agent: string): AgentFolder {
  const own = join(team.agents, agent);
  const generated = join(team.state, "agents", agent);
  return {
    root: own,
    work: join(own, "work"),
    temporary: join(own, "tmp"),
    settings: join(generated, "settings.json"),
    mcpConfig: join(generated, "mcp.json"),
    systemPrompt: join(generated, "system-prompt.md"),
    inputLog: join(team.logs, `${agent}.input.jsonl`),
    errorLog: join(team.logs, `${agent}.stderr.log`),
  };
}

export function reserveDraftFolder(teamsDir: string): string {
  mkdirSync(teamsDir, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(realpathSync(teamsDir), DRAFT_PREFIX));
}

export function checkNameIsFree(teamsDir: string, name: string): void {
  if (existsSync(join(teamsDir, name))) {
    throw new OperatorError(`Team ${name} already exists.`);
  }
}

export function createTeamFolder(
  teamsDir: string,
  team: NewTeam,
  hubDraft: string | undefined,
): void {
  mkdirSync(teamsDir, { recursive: true, mode: 0o700 });
  const folder = openTeamFolder(join(realpathSync(teamsDir), team.name));
  try {
    mkdirSync(folder.root, { mode: 0o700 });
  } catch (error) {
    if (hasErrorCode(error, "EEXIST")) {
      throw new OperatorError(`Team ${team.name} already exists.`);
    }
    throw error;
  }
  try {
    for (const directory of [folder.attachments, folder.logs, folder.state]) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    if (hubDraft !== undefined) {
      renameSync(hubDraft, folder.hub);
    }
    writeFileSync(folder.spec, team.spec);
    chmodSync(folder.spec, 0o444);
    const manifest: TeamManifest = {
      name: team.name,
      ref: team.ref,
      limits: team.limits,
      repository: team.repository,
      createdAt: new Date().toISOString(),
    };
    const draft = `${folder.manifest}.draft`;
    writeFileSync(draft, `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(draft, folder.manifest);
  } catch (error) {
    rmSync(folder.root, { recursive: true, force: true });
    throw error;
  }
}

export function listTeamNames(teamsDir: string): string[] {
  try {
    return readdirSync(teamsDir)
      .filter((name) => teamNameSchema.safeParse(name).success)
      .toSorted();
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return [];
    }
    throw error;
  }
}

export function readManifest(folder: TeamFolder): TeamManifest {
  return manifestSchema.parse(JSON.parse(readFileSync(folder.manifest, "utf8")));
}

export function completeLimits({ limits }: TeamManifest, { idleMinutes }: Config): TeamLimits {
  return teamLimitsSchema.parse({ idleMinutes, ...limits });
}

export function readSpec(folder: TeamFolder): string {
  return readFileSync(folder.spec, "utf8");
}

export function findTeamFolder(teamsDir: string, name: string): TeamFolder | undefined {
  if (!teamNameSchema.safeParse(name).success) {
    return undefined;
  }
  const folder = openTeamFolder(join(teamsDir, name));
  try {
    readManifest(folder);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR")) {
      return undefined;
    }
    throw error;
  }
  return openTeamFolder(realpathSync(folder.root));
}

export function deleteTeamFolder(folder: TeamFolder): void {
  rmSync(folder.root, { recursive: true, force: true });
}
