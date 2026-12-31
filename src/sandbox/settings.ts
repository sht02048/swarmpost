import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { type AgentSettings, agentSettingsSchema } from "../contract/index.ts";
import type { NetworkPermissions } from "../tools/definitions.ts";
import { CREDENTIAL_VARIABLES } from "./environment.ts";

const DENIED_COMMANDS = [
  "Bash(gh *)",
  "Bash(git push --force*)",
  "Bash(git push -f*)",
  "Bash(git push * --force*)",
  "Bash(git push * -f*)",
  "Bash(git push * +*)",
  "Bash(git * push --force*)",
  "Bash(git * push -f*)",
  "Bash(git * push * --force*)",
  "Bash(git * push * -f*)",
];

const DENIED_TOOLS = ["AskUserQuestion", "ListAgents", "SendMessage"];
const ALLOWED_TOOLS = ["Agent", "Bash", "Read", "WebFetch", "WebSearch", "mcp__board__*"];
const HOME_CREDENTIAL_DIRECTORIES = [".ssh", ".claude", ".config/gh"];
const HOME_CREDENTIAL_FILES = [".claude.json", ".git-credentials", ".netrc"];

export interface SandboxPaths {
  writableDirectories: string[];
  writableFiles: string[];
  privateDirectories: string[];
  sockets: string[];
  teamRoot: string;
}

const absoluteRule = (tool: "Edit" | "Read", path: string): string => `${tool}(/${path})`;

export function createAgentSettings(
  paths: SandboxPaths,
  allowedDomains: string[],
  permissions: NetworkPermissions,
): AgentSettings {
  const home = realpathSync(homedir());
  const customConfig = process.env["CLAUDE_CONFIG_DIR"];
  const unreadableDirectories = [
    ...HOME_CREDENTIAL_DIRECTORIES.map((path) => join(home, path)),
    ...(customConfig === undefined ? [] : [resolve(customConfig)]),
    ...paths.privateDirectories,
  ];
  const unreadableFiles = [
    ...HOME_CREDENTIAL_FILES.map((path) => join(home, path)),
    join(home, "**/.env"),
    join(paths.teamRoot, "**/.env"),
  ];
  return agentSettingsSchema.parse({
    permissions: {
      defaultMode: "dontAsk",
      disableBypassPermissionsMode: "disable",
      allow: [
        ...ALLOWED_TOOLS,
        ...paths.writableDirectories.map((path) => absoluteRule("Edit", `${path}/**`)),
        ...paths.writableFiles.map((path) => absoluteRule("Edit", path)),
      ],
      deny: [
        ...DENIED_TOOLS,
        ...DENIED_COMMANDS,
        ...unreadableDirectories.map((path) => absoluteRule("Read", `${path}/**`)),
        ...unreadableFiles.map((path) => absoluteRule("Read", path)),
      ],
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [...paths.writableDirectories, ...paths.writableFiles],
        denyRead: [...unreadableDirectories, ...unreadableFiles],
      },
      network: {
        allowedDomains,
        strictAllowlist: true,
        ...(paths.sockets.length === 0 ? {} : { allowUnixSockets: paths.sockets }),
        ...permissions,
      },
      credentials: {
        envVars: CREDENTIAL_VARIABLES.map((name) => ({ name, mode: "deny" })),
      },
    },
    idleCompaction: false,
    autoMemoryEnabled: false,
  });
}
