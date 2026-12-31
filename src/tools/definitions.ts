import type { AgentSettings, AgentTool } from "../contract/index.ts";

export type NetworkPermissions = Pick<AgentSettings["sandbox"]["network"], "allowLocalBinding">;

export interface ToolDefinition {
  description: string;
  runs: "board" | "supervisor-outside-sandbox" | "permission-only";
  settings: { network?: NetworkPermissions };
  exclusive: boolean;
}

export const TOOL_DEFINITIONS: Readonly<Record<AgentTool, ToolDefinition>> = {
  board: {
    description: "post and read on the board; every agent has it",
    runs: "board",
    settings: {},
    exclusive: false,
  },
  github: {
    description: "push branches to GitHub and open pull requests, in a team with a repository",
    runs: "supervisor-outside-sandbox",
    settings: {},
    exclusive: false,
  },
  "local-ports": {
    description: "run dev and test servers on a range of 20 ports that no other agent has",
    runs: "permission-only",
    settings: { network: { allowLocalBinding: true } },
    exclusive: false,
  },
  browser: {
    description:
      "run the operator's browser command, such as to test a page. Only one agent at a time can use it",
    runs: "supervisor-outside-sandbox",
    settings: {},
    exclusive: true,
  },
};

export function describeTools(): string {
  return Object.entries(TOOL_DEFINITIONS)
    .map(([name, { description }]) => `${name}: ${description}.`)
    .join(" ");
}

export function networkPermissionsOf(tools: AgentTool[]): NetworkPermissions {
  return tools.reduce<NetworkPermissions>(
    (permissions, tool) => ({ ...permissions, ...TOOL_DEFINITIONS[tool].settings.network }),
    {},
  );
}
