import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";

import {
  type OpenPrInput,
  openPrInputSchema,
  type OpenPrOutput,
  openPrOutputSchema,
  pushInputSchema,
  type PushOutput,
  pushOutputSchema,
} from "../contract/index.ts";
import { answer } from "./answer.ts";

export interface GitHubActions {
  push(request: z.infer<typeof pushInputSchema>): Promise<PushOutput>;
  openPr(request: OpenPrInput): Promise<OpenPrOutput>;
}

export function addGitHubTools(server: McpServer, actions: GitHubActions): void {
  server.registerTool(
    "push",
    {
      description:
        "Push a branch of the team from the hub to GitHub now. swarmpost also does this on its own within a minute of each change. Push your commits to the hub, origin, first.",
      inputSchema: pushInputSchema,
      outputSchema: pushOutputSchema,
    },
    (request) => answer<typeof pushOutputSchema>("push", () => actions.push(request)),
  );
  server.registerTool(
    "open_pr",
    {
      description:
        "Push a branch of the team to GitHub and open a pull request from it to the base branch. The answer has the link. Nobody in the team merges it.",
      inputSchema: openPrInputSchema,
      outputSchema: openPrOutputSchema,
    },
    (request) => answer<typeof openPrOutputSchema>("open_pr", () => actions.openPr(request)),
  );
}
