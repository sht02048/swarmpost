import { BoardError } from "../board/board-error.ts";
import type { AgentTool } from "../contract/index.ts";
import { runBrowser } from "../tools/browser.ts";
import type { GitHubActions } from "../tools/github-tools.ts";
import type { AgentActions } from "../tools/team-tools.ts";
import { ToolUse } from "../tools/tool-use.ts";
import type { TeamDatabase } from "./database.ts";
import type { TeamRepository } from "./team-repository.ts";

export interface OutsideToolUser {
  name: string;
  tools: AgentTool[];
  directory: string;
  signal: AbortSignal;
}

export interface OutsideToolServices {
  repository: TeamRepository | undefined;
  browserCommand: string | undefined;
  database: TeamDatabase;
}

export class OutsideTools {
  readonly #services: OutsideToolServices;
  readonly #use = new ToolUse();

  constructor(services: OutsideToolServices) {
    this.#services = services;
  }

  check(tools: AgentTool[]): void {
    const { repository, browserCommand } = this.#services;
    if (tools.includes("github") && repository === undefined) {
      throw new BoardError("This team has no repository, so no agent can have github.");
    }
    if (tools.includes("browser") && browserCommand === undefined) {
      throw new BoardError(
        "The operator has set no browserCommand in config.toml, so no agent can have browser.",
      );
    }
  }

  actionsOf(user: OutsideToolUser): Pick<AgentActions, "onGitHub" | "runBrowser"> {
    const { repository, browserCommand } = this.#services;
    const { name, tools, directory, signal } = user;
    return {
      ...(repository !== undefined && tools.includes("github")
        ? { onGitHub: this.#githubActionsOf(name, repository) }
        : {}),
      ...(browserCommand !== undefined && tools.includes("browser")
        ? {
            runBrowser: (args) =>
              this.#use.run("browser", name, () =>
                runBrowser({ command: browserCommand, args, directory, signal }),
              ),
          }
        : {}),
    };
  }

  #githubActionsOf(name: string, { github }: TeamRepository): GitHubActions {
    const { database } = this.#services;
    return {
      push: ({ branch }) => this.#use.run("github", name, () => github.push(branch)),
      openPr: (request) =>
        this.#use.run("github", name, () =>
          github.openPr(request, (url) => database.addPullRequest(url, request.branch, name)),
        ),
    };
  }
}
