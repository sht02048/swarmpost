import { BoardError } from "../board/board-error.ts";
import type { AgentTool } from "../contract/index.ts";
import { TOOL_DEFINITIONS } from "./definitions.ts";

interface Use {
  agent: string;
  calls: number;
}

export class ToolUse {
  readonly #inUse = new Map<AgentTool, Use>();

  async run<T>(tool: AgentTool, agent: string, work: () => Promise<T>): Promise<T> {
    if (!TOOL_DEFINITIONS[tool].exclusive) {
      return work();
    }
    const use = this.#inUse.get(tool) ?? { agent, calls: 0 };
    if (use.agent !== agent) {
      throw new BoardError(`${tool} is busy, used by ${use.agent}. Try again later.`);
    }
    use.calls += 1;
    this.#inUse.set(tool, use);
    try {
      return await work();
    } finally {
      use.calls -= 1;
      if (use.calls === 0) {
        this.#inUse.delete(tool);
      }
    }
  }
}
