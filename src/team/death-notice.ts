import { open } from "node:fs/promises";

import { hideKnownSecrets } from "../hub/secrets.ts";
import { readSubscriptionToken } from "../runner/subscription-token.ts";
import { CREDENTIAL_VARIABLES } from "../sandbox/environment.ts";
import { describeError } from "./operator-error.ts";
import { readPlan } from "./plan.ts";
import { toOneLine } from "./soul.ts";

const READ_BYTES = 16 * 1024;
const LAST_LINES = 5;
const MAX_LINE_LENGTH = 160;
const MAX_TASKS = 6;
const MAX_TASK_LENGTH = 110;
const NAME = /[a-z0-9-]+/gi;
const KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[\s\S]*?(?:-----END [A-Z0-9 ]*-----|$)/g;
const LOGIN_IN_ADDRESS = /(\w:\/\/)[^\s/@]+@/g;
const AUTHORIZATION = /(\bauthorization["']?\s*[=:]\s*).+/gi;
const BEARER = /\b(Bearer|Basic)\s+\S+/gi;
const SECRET_NAME =
  "[\\w-]*(?:token|secret|passw(?:or)?d|passphrase|credential|(?:api|access|private)[_-]?key)[\\w-]*";
const SECRET_VALUE = `(?:"[^"]*"|'[^']*'|\\S+)`;
const NAMED_SECRET = new RegExp(`(${SECRET_NAME}["']?\\s*[=:]\\s*)${SECRET_VALUE}`, "gi");
const SECRET_OPTION = new RegExp(`(--${SECRET_NAME}\\s+)${SECRET_VALUE}`, "gi");

export interface Death {
  name: string;
  cause: string;
  errorLog: string;
  errorLogStart: number;
  plan: string;
  restarts: string;
}

const clip = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

function knownCredentials(): string[] {
  const inherited = CREDENTIAL_VARIABLES.map((name) => process.env[name]);
  return [readSubscriptionToken(), ...inherited].filter(
    (value): value is string => value !== undefined && value !== "",
  );
}

function hideSecrets(text: string, credentials: string[]): string {
  const withoutCredentials = credentials.reduce(
    (hidden, value) => hidden.replaceAll(value, "[secret]"),
    text,
  );
  return hideKnownSecrets(withoutCredentials.replaceAll(KEY_BLOCK, "[secret]"))
    .replaceAll(LOGIN_IN_ADDRESS, "$1")
    .replaceAll(AUTHORIZATION, "$1[secret]")
    .replaceAll(BEARER, "$1 [secret]")
    .replaceAll(NAMED_SECRET, "$1[secret]")
    .replaceAll(SECRET_OPTION, "$1[secret]");
}

async function readEnd(path: string, start: number): Promise<string> {
  await using file = await open(path, "r");
  const { size } = await file.stat();
  const from = Math.max(start, size - READ_BYTES);
  const { buffer, bytesRead } = await file.read(Buffer.alloc(READ_BYTES), 0, READ_BYTES, from);
  const text = buffer.toString("utf8", 0, bytesRead);
  return from > start ? text.slice(text.indexOf("\n") + 1) : text;
}

async function readLastErrors({ errorLog, errorLogStart }: Death): Promise<string[]> {
  try {
    const text = hideSecrets(await readEnd(errorLog, errorLogStart), knownCredentials());
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .slice(-LAST_LINES)
      .map((line) => clip(line.trimEnd(), MAX_LINE_LENGTH));
  } catch (error) {
    console.error(`Could not read ${errorLog}: ${describeError(error)}`);
    return [];
  }
}

async function readOpenTasks({ name, plan }: Death): Promise<string[]> {
  const { items } = await readPlan(plan);
  const tasks = items.filter(
    ({ owner, status }) =>
      status !== "done" && [...owner.matchAll(NAME)].some(([owned]) => owned === name),
  );
  const shown = tasks
    .slice(0, MAX_TASKS)
    .map(({ spec, state }) => clip(`- ${toOneLine(spec)} (${toOneLine(state)})`, MAX_TASK_LENGTH));
  return tasks.length > MAX_TASKS ? [...shown, `- and ${tasks.length - MAX_TASKS} more`] : shown;
}

export async function describeDeath(death: Death): Promise<string> {
  const errors = await readLastErrors(death);
  const tasks = await readOpenTasks(death);
  return [
    `${death.name} is dead and stays dead: ${death.restarts}.`,
    `Last error: ${clip(toOneLine(death.cause), MAX_LINE_LENGTH)}`,
    ...(errors.length === 0
      ? ["It wrote nothing to stderr."]
      : ["The end of its stderr:", ...errors]),
    ...(tasks.length === 0
      ? ["PLAN.md has no open task with it as the owner."]
      : ["Its open tasks in PLAN.md:", ...tasks]),
    "Give its work to another agent, or spawn a new one under a new name.",
  ].join("\n");
}
