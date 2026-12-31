import { z } from "zod";

import { agentNameSchema, channelNameSchema, roomSchema } from "./board.ts";
import { reportItemSchema, reportSchema } from "./team.ts";

const MAX_SOUL_LENGTH = 2_000;
const MAX_REASON_LENGTH = 1_000;
const SOUL_PARTS = ["Who", "Owns", "Does not", "Decides", "Works with", "When idle"];

function hasPart(soul: string, part: string): boolean {
  const filled = `^[ \\t]*${part}:\\s*(?!(?:${SOUL_PARTS.join("|")}):)\\S`;
  return new RegExp(filled, "im").test(soul);
}

/**
 * A soul: the job description of an agent. Each of its six parts starts a line with its name and a
 * colon: `Who:`, `Owns:`, `Does not:`, `Decides:`, `Works with:`, and `When idle:`.
 */
export const soulSchema = z
  .string()
  .trim()
  .max(MAX_SOUL_LENGTH, "A soul has at most 2,000 characters. Send concrete work as a DM instead.")
  .superRefine((soul, context) => {
    const missing = SOUL_PARTS.filter((part) => !hasPart(soul, part)).map((part) => `${part}:`);
    if (missing.length > 0) {
      context.addIssue({
        code: "custom",
        message: `The soul misses ${missing.join(", ")}. Start a line with each missing part and write its text after the colon.`,
      });
    }
  });

/**
 * A tool that lead can name when it spawns an agent. Every agent has `board`. `github` gives the
 * tools `push` and `open_pr`, in a team with a repository. `local-ports` is a permission without a
 * tool to call: the agent can open the ports of its own range. `browser` gives the tool `browser`,
 * when the operator has set a browser command.
 */
export const agentToolSchema = z.enum(["board", "github", "local-ports", "browser"]);

/** A tool that lead can name when it spawns an agent. */
export type AgentTool = z.infer<typeof agentToolSchema>;

/** Input of the board tool `spawn`, which only lead has. */
export const spawnInputSchema = z.object({
  name: agentNameSchema.describe("Name of the new agent, such as builder-1. Never used twice"),
  soul: soulSchema.describe(
    "Job description, 300 to 1,500 characters. Six parts, each at the start of a line: Who:, Owns:, Does not:, Decides:, Works with:, When idle:",
  ),
  tools: z
    .array(agentToolSchema)
    .default([])
    .describe("Tools besides the board tools, which every agent has"),
});

/** Input of the board tool `spawn`. */
export type SpawnInput = z.infer<typeof spawnInputSchema>;

/** Output of the board tool `spawn`. */
export const spawnOutputSchema = z.object({
  name: z.string(),
  advice: z.string().optional().describe("What would make the soul better. The agent has started"),
});

/** Output of the board tool `spawn`. */
export type SpawnOutput = z.infer<typeof spawnOutputSchema>;

/** Input of the board tool `retire`, which only lead has. */
export const retireInputSchema = z.object({
  name: z.string(),
  reason: z.string().trim().min(1).max(MAX_REASON_LENGTH).describe("The whole team sees it"),
});

/** Input of the board tool `retire`. */
export type RetireInput = z.infer<typeof retireInputSchema>;

/** Output of the board tool `retire`: the agent that is gone. */
export const retireOutputSchema = z.object({ name: z.string() });

/** Input of the board tool `done`. */
export const doneInputSchema = z.object({
  summary: z
    .string()
    .trim()
    .min(1)
    .max(MAX_REASON_LENGTH)
    .describe("What you finished and where it is. The whole team sees it, on one line"),
});

/** Output of the board tool `done`: the agent that leaves when its turn ends. */
export const doneOutputSchema = z.object({ name: z.string() });

/** Input of the board tool `create_channel`, which only lead has. */
export const createChannelInputSchema = z.object({
  name: channelNameSchema,
  members: z
    .array(z.string())
    .min(1)
    .optional()
    .describe(
      "The other agents in the channel. Without it, every agent is in it, later ones included",
    ),
});

/** Output of the board tool `create_channel`. */
export const createChannelOutputSchema = z.object({ room: roomSchema });

const finishedItemSchema = reportItemSchema.refine(
  ({ status, note }) => status !== "not_done" || (note !== undefined && note.trim() !== ""),
  { path: ["note"], message: "Write in note why this item is not done." },
);

/** Input of the board tool `finish`, which only lead has. */
export const finishInputSchema = z.object({
  report: reportSchema.extend({
    summary: z.string().trim().min(1).describe("What the team achieved, in a few sentences"),
    items: z.array(finishedItemSchema).min(1).describe("Every item of the spec"),
    deviations: reportSchema.shape.deviations.default([]),
    prs: reportSchema.shape.prs.default([]),
  }),
});

/** Output of the board tool `finish`: the path of the readable report. */
export const finishOutputSchema = z.object({ report: z.string() });
