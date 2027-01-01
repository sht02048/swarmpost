import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import { postBodySchema, type TeamLimits, teamNameSchema } from "../contract/index.ts";
import { nameTeamBranch, type Repository } from "../hub/repository.ts";
import type { Config } from "../team/config.ts";
import type { NewTeam } from "../team/folder.ts";
import { LEAD } from "../team/lead.ts";
import { describeError } from "../team/operator-error.ts";
import { pickTeamName } from "../team/teams.ts";
import type { SayRequest } from "../tools/operator-access.ts";
import { UsageError } from "./usage-error.ts";

const JSON_OPTION = { json: { type: "boolean", default: false } } as const;

const TEAM_OPTIONS = {
  ...JSON_OPTION,
  spec: { type: "string" },
  ref: { type: "string" },
  "max-agents": { type: "string" },
  "max-total": { type: "string" },
  hours: { type: "string" },
  "idle-minutes": { type: "string" },
  repo: { type: "string" },
  base: { type: "string" },
} as const;

const TEAM_ONLY_OPTIONS = [
  "ref",
  "max-agents",
  "max-total",
  "hours",
  "idle-minutes",
  "repo",
  "base",
] as const;

const FALLBACK_NAME = "team";
const DERIVED_NAME_LENGTH = 50;
const REMOTE_ADDRESS = /^(?:[a-z][a-z+]*:\/\/|[^\s/:-][^\s/:]*:)\S/i;
const LOGIN_IN_ADDRESS = /^https?:\/\/[^/]*@/i;

function parse<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch (error) {
    throw new UsageError(describeError(error));
  }
}

function readTeamName(positionals: string[]): string {
  const [name, ...rest] = positionals;
  if (name === undefined || rest.length > 0) {
    throw new UsageError("Give the name of one team.");
  }
  return name;
}

function checkNewName(name: string): string {
  if (!teamNameSchema.safeParse(name).success) {
    throw new UsageError(
      `${name} is not a valid team name. Use lowercase letters, digits, and -, at most 64 characters.`,
    );
  }
  return name;
}

function readPositive(option: string, value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new UsageError(`--${option} must be a positive number.`);
  }
  return number;
}

function readCount(option: string, value: string | undefined): number | undefined {
  const number = readPositive(option, value);
  if (number !== undefined && !Number.isSafeInteger(number)) {
    throw new UsageError(`--${option} must be a whole number.`);
  }
  return number;
}

type TeamOptions = ReturnType<typeof parse<typeof TEAM_OPTIONS>>["values"];

function readLimits(values: TeamOptions, config: Config): TeamLimits {
  const wantedAgents = readCount("max-agents", values["max-agents"]);
  const wantedTotal = readCount("max-total", values["max-total"]);
  const maxTotal = wantedTotal ?? Math.max(config.maxTotal, wantedAgents ?? 1);
  const maxAgents = wantedAgents ?? Math.min(config.maxAgents, maxTotal);
  if (maxAgents > maxTotal) {
    throw new UsageError("--max-agents must not be larger than --max-total.");
  }
  return {
    maxAgents,
    maxTotal,
    hours: readPositive("hours", values.hours) ?? null,
    idleMinutes: readPositive("idle-minutes", values["idle-minutes"]) ?? config.idleMinutes,
  };
}

function readSpecFile(path: string): string {
  let spec: string;
  try {
    spec = readFileSync(path, "utf8");
  } catch (error) {
    throw new UsageError(`Could not read the spec: ${describeError(error)}`);
  }
  if (spec.trim() === "") {
    throw new UsageError(`The spec ${path} is empty.`);
  }
  return spec;
}

function deriveName(specPath: string): string {
  const slug = basename(specPath, extname(specPath))
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .slice(0, DERIVED_NAME_LENGTH)
    .replaceAll(/^-+|-+$/g, "");
  return slug === "" ? FALLBACK_NAME : slug;
}

function findRepository(repo: string): string {
  if (LOGIN_IN_ADDRESS.test(repo)) {
    throw new UsageError(
      "--repo must not contain a login or token. Git uses the login that you have set up.",
    );
  }
  if (existsSync(repo)) {
    return realpathSync(repo);
  }
  if (!REMOTE_ADDRESS.test(repo)) {
    throw new UsageError(`--repo ${repo} is neither a folder nor the address of a repository.`);
  }
  return repo;
}

function readRepository(team: string, { repo, base }: TeamOptions): Repository | null {
  if (repo === undefined && base === undefined) {
    return null;
  }
  if (!repo || !base) {
    throw new UsageError("Give --repo and --base together, or neither.");
  }
  return { address: findRepository(repo), baseBranch: base, teamBranch: nameTeamBranch(team) };
}

function readNewTeam(name: string, specPath: string, values: TeamOptions, config: Config): NewTeam {
  return {
    name: checkNewName(name),
    spec: readSpecFile(specPath),
    ref: values.ref ?? null,
    limits: readLimits(values, config),
    repository: readRepository(name, values),
  };
}

export function parseNew(args: string[], config: Config): { json: boolean; team: NewTeam } {
  const { values, positionals } = parse(args, TEAM_OPTIONS);
  const name = readTeamName(positionals);
  if (values.spec === undefined) {
    throw new UsageError("Give the spec with --spec <file>.");
  }
  return { json: values.json, team: readNewTeam(name, values.spec, values, config) };
}

export interface StartArguments {
  json: boolean;
  name: string;
  newTeam: NewTeam | undefined;
}

export function parseStart(args: string[], config: Config): StartArguments {
  const { values, positionals } = parse(args, TEAM_OPTIONS);
  if (values.spec === undefined) {
    const misplaced = TEAM_ONLY_OPTIONS.find((option) => values[option] !== undefined);
    if (misplaced !== undefined) {
      throw new UsageError(
        `--${misplaced} needs --spec, because it is set when a team is created.`,
      );
    }
    return { json: values.json, name: readTeamName(positionals), newTeam: undefined };
  }
  const name =
    positionals.length === 0
      ? pickTeamName(config.teamsDir, deriveName(values.spec))
      : readTeamName(positionals);
  return { json: values.json, name, newTeam: readNewTeam(name, values.spec, values, config) };
}

export function parseTeam(args: string[]): { json: boolean; name: string } {
  const { values, positionals } = parse(args, JSON_OPTION);
  return { json: values.json, name: readTeamName(positionals) };
}

export function parseStatus(args: string[]): { json: boolean; name: string; wait: boolean } {
  const { values, positionals } = parse(args, {
    ...JSON_OPTION,
    wait: { type: "boolean", default: false },
  });
  return { json: values.json, name: readTeamName(positionals), wait: values.wait };
}

export function parseStop(args: string[]): { json: boolean; name: string; now: boolean } {
  const { values, positionals } = parse(args, {
    ...JSON_OPTION,
    now: { type: "boolean", default: false },
  });
  return { json: values.json, name: readTeamName(positionals), now: values.now };
}

export function parseChat(args: string[]): { json: boolean; name: string; after: number } {
  const { values, positionals } = parse(args, {
    ...JSON_OPTION,
    after: { type: "string", default: "0" },
  });
  if (!/^\d+$/.test(values.after) || !Number.isSafeInteger(Number(values.after))) {
    throw new UsageError("--after must be the number of a post, or 0.");
  }
  return { json: values.json, name: readTeamName(positionals), after: Number(values.after) };
}

export function parseSay(args: string[]): { json: boolean; name: string; request: SayRequest } {
  const { values, positionals } = parse(args, {
    ...JSON_OPTION,
    to: { type: "string" },
    room: { type: "string" },
  });
  const [name, body, ...rest] = positionals;
  if (name === undefined || body === undefined || rest.length > 0) {
    throw new UsageError('Give the name of one team and the text in quotes: say <team> "<text>".');
  }
  if (values.to !== undefined && values.room !== undefined) {
    throw new UsageError("Give --to or --room, not both.");
  }
  if (!postBodySchema.safeParse(body).success) {
    throw new UsageError("The text must have 1 to 2,000 characters.");
  }
  const target = values.room === undefined ? { to: [values.to ?? LEAD] } : { room: values.room };
  return { json: values.json, name, request: { body, ...target } };
}

export function parseList(args: string[]): { json: boolean } {
  const { values, positionals } = parse(args, JSON_OPTION);
  if (positionals.length > 0) {
    throw new UsageError("list takes no team name.");
  }
  return { json: values.json };
}
