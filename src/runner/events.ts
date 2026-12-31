import { z } from "zod";

import type { AgentActivity } from "../team/database.ts";
import { type Usage, UsageCounter } from "./usage.ts";

const textOrBlocks = z.union([
  z.string().transform(() => []),
  z.array(
    z.union([
      z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string() }),
      z.object({ type: z.literal("tool_result"), tool_use_id: z.string() }),
      z.object({ type: z.string() }).transform(() => ({ type: "other" as const })),
    ]),
  ),
]);

const messageSchema = z.object({
  type: z.enum(["assistant", "user"]),
  parent_tool_use_id: z.string().nullish(),
  message: z.object({ content: textOrBlocks }),
});

const modelUsageSchema = z.object({
  inputTokens: z.int(),
  outputTokens: z.int(),
  cacheReadInputTokens: z.int(),
  cacheCreationInputTokens: z.int(),
});

const resultSchema = z.object({
  type: z.literal("result"),
  total_cost_usd: z.number(),
  modelUsage: z.record(z.string(), modelUsageSchema),
});

const initSchema = z.object({ type: z.literal("system"), subtype: z.literal("init") });

const eventSchema = z.union([messageSchema, resultSchema, initSchema]);
const anyEventSchema = z.object({ type: z.string() });
const FOLLOWED_TYPES = new Set(["assistant", "user", "result"]);
const RECEIPT_TYPE = "control_response";

type AgentEvent = z.infer<typeof eventSchema>;
type ModelUsage = z.infer<typeof modelUsageSchema>;

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

const total = (usages: ModelUsage[], key: keyof ModelUsage): number =>
  usages.reduce((sum, usage) => sum + usage[key], 0);

export class ActivityTracker {
  readonly #unreadableTypes = new Set<string>();
  readonly #runningTools = new Map<string, string>();
  readonly #usage: UsageCounter;
  #state: "working" | "idle" = "working";
  #quietSince = Date.now();

  constructor(earlier: Usage) {
    this.#usage = new UsageCounter(earlier);
  }

  get isWorking(): boolean {
    return this.#state === "working";
  }

  get quietSince(): number {
    return this.#quietSince;
  }

  receiveInput(): AgentActivity {
    if (!this.isWorking) {
      this.#quietSince = Date.now();
    }
    this.#state = "working";
    return this.#current();
  }

  readLine(line: string): AgentActivity | undefined {
    const json = parseJson(line);
    const { data: envelope } = anyEventSchema.safeParse(json);
    if (envelope?.type === RECEIPT_TYPE) {
      return undefined;
    }
    this.#quietSince = Date.now();
    if (envelope === undefined) {
      return undefined;
    }
    const event = eventSchema.safeParse(json);
    if (event.success) {
      this.#apply(event.data);
    } else if (FOLLOWED_TYPES.has(envelope.type) && !this.#unreadableTypes.has(envelope.type)) {
      this.#unreadableTypes.add(envelope.type);
      console.error(`Could not read a ${envelope.type} event. Claude Code may have changed it.`);
    }
    return this.#current();
  }

  #current(): AgentActivity {
    return {
      ...this.#usage.sum,
      state: this.#state,
      currentTool: [...this.#runningTools.values()].at(-1) ?? null,
      lastActivityAt: new Date().toISOString(),
    };
  }

  #apply(event: AgentEvent): void {
    switch (event.type) {
      case "system":
        this.#state = "working";
        return;
      case "result":
        this.#finishTurn(event.total_cost_usd, Object.values(event.modelUsage));
        return;
      case "assistant":
      case "user":
        if (event.parent_tool_use_id == null) {
          this.#state = "working";
          this.#trackTools(event.message.content);
        }
        return;
      default:
        event satisfies never;
    }
  }

  #finishTurn(costUsd: number, usages: ModelUsage[]): void {
    this.#runningTools.clear();
    this.#state = "idle";
    this.#usage.readProcessTotal({
      costUsd,
      tokens: {
        input: total(usages, "inputTokens"),
        output: total(usages, "outputTokens"),
        cacheRead: total(usages, "cacheReadInputTokens"),
        cacheCreation: total(usages, "cacheCreationInputTokens"),
      },
    });
  }

  #trackTools(blocks: z.infer<typeof textOrBlocks>): void {
    for (const block of blocks) {
      if (block.type === "tool_use") {
        this.#runningTools.set(block.id, block.name);
      } else if (block.type === "tool_result") {
        this.#runningTools.delete(block.tool_use_id);
      }
    }
  }
}
