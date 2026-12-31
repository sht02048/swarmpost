import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parse } from "smol-toml";
import { z } from "zod";

import { allowedDomainSchema } from "../contract/index.ts";
import { hasErrorCode, OperatorError } from "./operator-error.ts";

const DEFAULT_ALLOWED_DOMAINS = [
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
];

const commandSchema = z
  .string()
  .min(1)
  .transform(expandHome)
  .refine((command) => isAbsolute(command) || !command.includes("/"), {
    message: "must be a command name, an absolute path, or start with ~/",
  });

const configSchema = z
  .strictObject({
    teamsDir: z
      .string()
      .transform(expandHome)
      .refine(isAbsolute, { message: "must be an absolute path or start with ~/" })
      .optional(),
    claudeCommand: commandSchema.default("claude"),
    githubCommand: commandSchema.default("gh"),
    browserCommand: commandSchema.optional(),
    maxAgents: z.int().positive().default(8),
    maxTotal: z.int().positive().default(16),
    stopGraceSeconds: z.number().positive().default(60),
    idleMinutes: z.number().positive().default(30),
    silentMinutes: z.number().positive().default(15),
    interruptSeconds: z.number().positive().default(60),
    restartWindowMinutes: z.number().positive().default(30),
    mirrorSeconds: z.number().positive().default(30),
    maxFileMegabytes: z.number().positive().default(5),
    allowedDomains: z.array(allowedDomainSchema).default(DEFAULT_ALLOWED_DOMAINS),
  })
  .transform((config) => ({
    ...config,
    teamsDir: config.teamsDir ?? join(baseDirectory("XDG_DATA_HOME", ".local/share"), "teams"),
  }));

export type Config = z.infer<typeof configSchema>;

function expandHome(path: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function baseDirectory(variable: string, fallback: string): string {
  const configured = process.env[variable];
  const base =
    configured !== undefined && isAbsolute(configured) ? configured : join(homedir(), fallback);
  return join(base, "swarmpost");
}

function configDirectory(): string {
  return baseDirectory("XDG_CONFIG_HOME", ".config");
}

export function secretsDirectory(): string {
  return join(configDirectory(), "secrets");
}

export function portLocksDirectory(): string {
  return join(baseDirectory("XDG_STATE_HOME", ".local/state"), "ports");
}

function readConfigFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return "";
    }
    throw error;
  }
}

function parseToml(path: string, text: string): unknown {
  try {
    return parse(text);
  } catch (error) {
    throw new OperatorError(`${path} is not valid TOML: ${String(error)}`);
  }
}

export function loadConfig(): Config {
  const path = join(configDirectory(), "config.toml");
  const result = configSchema.safeParse(parseToml(path, readConfigFile(path)));
  if (!result.success) {
    throw new OperatorError(`${path} is not valid:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
