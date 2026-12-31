import { type AgentMcpConfig, agentMcpConfigSchema } from "../contract/index.ts";

export function createAgentMcpConfig(url: string, token: string): AgentMcpConfig {
  return agentMcpConfigSchema.parse({
    mcpServers: {
      board: {
        type: "http",
        url,
        headers: { Authorization: `Bearer ${token}` },
        alwaysLoad: true,
      },
    },
  });
}
