import type { McpServer } from "@modelcontextprotocol/server";

import { browserInputSchema, type BrowserOutput, browserOutputSchema } from "../contract/index.ts";
import { answer } from "./answer.ts";

export type RunBrowser = (args: string[]) => Promise<BrowserOutput>;

export function addBrowserTool(server: McpServer, run: RunBrowser): void {
  server.registerTool(
    "browser",
    {
      description:
        "Run the operator's browser command with these arguments, outside your sandbox, in your work folder. It answers when the command has ended, after 5 minutes at most. Only one agent at a time can use it, and it is refused as busy while another agent does. Start with --help to see what the command can do.",
      inputSchema: browserInputSchema,
      outputSchema: browserOutputSchema,
    },
    ({ args }) => answer<typeof browserOutputSchema>("browser", () => run(args)),
  );
}
