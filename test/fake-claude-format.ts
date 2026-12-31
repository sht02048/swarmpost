import { z } from "zod";

const stepSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("say"), text: z.string() }),
  z.object({
    do: z.literal("tool"),
    name: z.string(),
    input: z.record(z.string(), z.unknown()).default({}),
    ms: z.number().default(0),
    hold: z.boolean().default(false),
  }),
  z.object({
    do: z.literal("board"),
    tool: z.string(),
    input: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({ do: z.literal("hold") }),
  z.object({ do: z.literal("freeze") }),
  z.object({ do: z.literal("spawn"), stdout: z.enum(["ignore", "inherit"]).default("ignore") }),
  z.object({ do: z.literal("serve") }),
  z.object({ do: z.literal("complain"), text: z.string() }),
  z.object({ do: z.literal("wait"), ms: z.number() }),
  z.object({
    do: z.literal("spend"),
    costUsd: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
  }),
  z.object({ do: z.literal("print"), line: z.string() }),
  z.object({ do: z.literal("exit"), code: z.number() }),
]);

const turnsSchema = z.array(z.array(stepSchema)).default([]);
const scriptSchema = { turns: turnsSchema, resumed: turnsSchema };

export const scenarioSchema = z.object({
  version: z.string().default("9.9.9 (Fake Claude)"),
  ignoreSigterm: z.boolean().default(false),
  ...scriptSchema,
  peers: z.record(z.string(), z.object(scriptSchema)).default({}),
});

export const recordSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("start"),
    agent: z.string(),
    ports: z.object({ first: z.string().optional(), range: z.string().optional() }),
    pid: z.number(),
    args: z.array(z.string()),
    envNames: z.array(z.string()),
    noProxy: z.array(z.string().optional()),
    cwd: z.string(),
    tmpdir: z.string(),
  }),
  z.object({ kind: z.literal("stdin"), agent: z.string(), line: z.string() }),
  z.object({
    kind: z.literal("board"),
    agent: z.string(),
    tool: z.string(),
    isError: z.boolean(),
    text: z.string(),
  }),
  z.object({ kind: z.literal("spawn"), pid: z.number() }),
  z.object({ kind: z.literal("sigterm") }),
]);

export type Step = z.infer<typeof stepSchema>;
export type Scenario = z.infer<typeof scenarioSchema>;
export type ScenarioInput = z.input<typeof scenarioSchema>;
export type Record = z.infer<typeof recordSchema>;
