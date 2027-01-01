import { z } from "zod";

import { protocol } from "./protocol.ts";

/** Name of a team: lowercase letters, digits, and `-`, starting with a letter or a digit. */
export const teamNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/**
 * State of a team. A team that was created but not started is `starting` with no `startedAt`.
 * `finished`, `stopped`, and `failed` are final.
 */
export const teamStateSchema = z.enum([
  "starting",
  "working",
  "idle",
  "finished",
  "stopped",
  "failed",
]);

/** State of a team. */
export type TeamState = z.infer<typeof teamStateSchema>;

/**
 * State of an agent. `gone` means that it left or was ended on purpose, `dead` that its process
 * ended on its own. A dead agent is restarted, unless that has failed too often.
 */
export const agentStateSchema = z.enum(["working", "idle", "gone", "dead"]);

/** State of an agent. */
export type AgentState = z.infer<typeof agentStateSchema>;

/**
 * Whether the supervisor process of a team is there. `missing` means that the team should have one
 * and does not. `none` means that the team needs none: it has not started or it has ended.
 */
export const supervisorStateSchema = z.enum(["running", "missing", "none"]);

/** Whether the supervisor process of a team is there. */
export type SupervisorState = z.infer<typeof supervisorStateSchema>;

/**
 * Limits of a team. `maxAgents` counts the agents that are working or idle, without the lead.
 * `maxTotal` counts every agent that the team has made, with the lead and those that have left.
 * `hours` is null when the team has no time limit.
 * `idleMinutes` is how long every agent is idle before the lead is asked to finish or go on.
 */
export const teamLimitsSchema = z
  .object({
    maxAgents: z.int().positive(),
    maxTotal: z.int().positive(),
    hours: z.number().positive().nullable(),
    idleMinutes: z.number().positive(),
  })
  .refine(({ maxAgents, maxTotal }) => maxAgents <= maxTotal, {
    message: "maxAgents must not be larger than maxTotal",
  });

/** Limits of a team. */
export type TeamLimits = z.infer<typeof teamLimitsSchema>;

/** Tokens that an agent has used since it started. */
export const tokenUsageSchema = z.object({
  input: z.int().nonnegative(),
  output: z.int().nonnegative(),
  cacheRead: z.int().nonnegative(),
  cacheCreation: z.int().nonnegative(),
});

/** Tokens that an agent has used since it started. */
export type TokenUsage = z.infer<typeof tokenUsageSchema>;

/** One spec item in a report. */
export const reportItemSchema = z.object({
  spec: z.string().describe("The spec item: its number and what it asks for"),
  status: z.enum(["done", "partial", "not_done"]),
  note: z
    .string()
    .optional()
    .describe("What is missing and why. Required when the status is not_done"),
});

/** One spec item in a report. */
export type ReportItem = z.infer<typeof reportItemSchema>;

/**
 * What a team leaves at its end. Lead writes it with `finish`. When the team ends without that,
 * swarmpost makes one from the plan and the board.
 */
export const reportSchema = z.object({
  summary: z.string(),
  items: z.array(reportItemSchema),
  deviations: z
    .array(z.string())
    .describe("What the team did differently from the spec, and how it read the unclear points"),
  prs: z.array(z.string()).describe("Links of the pull requests that the team opened"),
});

/** What a team leaves at its end. */
export type Report = z.infer<typeof reportSchema>;

/** One agent in the output of `swarmpost status --json`. */
export const agentStatusSchema = z.object({
  name: z.string(),
  soulFirstLine: z.string(),
  tools: z.array(z.string()),
  state: agentStateSchema,
  currentTool: z.string().nullable(),
  lastActivityAt: z.iso.datetime().nullable(),
  costUsd: z.number().nonnegative(),
  tokens: tokenUsageSchema,
});

/** One agent in the output of `swarmpost status --json`. */
export type AgentStatus = z.infer<typeof agentStatusSchema>;

/**
 * Output of `swarmpost status --json`. The optional fields are absent while the team has nothing
 * to put in them, such as `repo` for a team without a repository.
 */
export const statusOutputSchema = z.object({
  protocol: z.literal(protocol),
  team: z.object({
    name: teamNameSchema,
    ref: z.string().nullable(),
    state: teamStateSchema,
    failure: z.string().nullable().describe("Why the team failed"),
    supervisor: supervisorStateSchema,
    startedAt: z.iso.datetime().nullable(),
    endedAt: z.iso.datetime().nullable(),
    spec: z.string().describe("Path of the team's read-only copy of the spec"),
    claudeVersion: z.string().nullable(),
    limits: teamLimitsSchema,
    runningAgents: z.int().nonnegative().describe("Agents working or idle, with the lead"),
    totalAgents: z.int().nonnegative(),
    repo: z.string().optional().describe("Address or path of the original repository"),
    baseBranch: z.string().optional(),
    teamBranch: z.string().optional(),
    lastSeq: z.int().nonnegative().optional(),
    openPrs: z
      .array(z.string())
      .optional()
      .describe("Links of the pull requests that the team opened. Absent without a repository"),
    report: reportSchema.optional(),
  }),
  agents: z.array(agentStatusSchema),
});

/** Output of `swarmpost status --json`. */
export type StatusOutput = z.infer<typeof statusOutputSchema>;

/** Output of `swarmpost list --json`. */
export const listOutputSchema = z.object({
  protocol: z.literal(protocol),
  teams: z.array(
    z.object({
      name: teamNameSchema,
      ref: z.string().nullable(),
      state: teamStateSchema,
      startedAt: z.iso.datetime().nullable(),
    }),
  ),
});

/** Output of `swarmpost list --json`. */
export type ListOutput = z.infer<typeof listOutputSchema>;

/** Output of `new`, `start`, `resume`, and `stop` with `--json`. */
export const teamOutputSchema = z.object({
  protocol: z.literal(protocol),
  team: z.object({ name: teamNameSchema, state: teamStateSchema }),
});

/** Output of `new`, `start`, `resume`, and `stop` with `--json`. */
export type TeamOutput = z.infer<typeof teamOutputSchema>;

/** Output of `swarmpost clean --json`. */
export const cleanOutputSchema = z.object({
  protocol: z.literal(protocol),
  cleaned: teamNameSchema,
});

/** Output of `swarmpost clean --json`. */
export type CleanOutput = z.infer<typeof cleanOutputSchema>;
