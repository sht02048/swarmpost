import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { LEAD } from "../src/team/lead.ts";
import type { BoardClient } from "./board-client.ts";
import { type Record, type Scenario, scenarioSchema, type Step } from "./fake-claude-format.ts";

const MODEL = "fake-model";
const RELEASE_POLL_MS = 50;
const agent = basename(dirname(process.cwd()));
const sessionId = readOption("--session-id") ?? randomUUID();

let costUsd = 0;
let board: BoardClient | undefined;
const tokens = { inputTokens: 0, outputTokens: 0 };

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

function readOption(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function record(entry: Record): void {
  appendFileSync(requiredEnv("FAKE_CLAUDE_RECORD"), `${JSON.stringify(entry)}\n`);
}

function emit(event: object): void {
  process.stdout.write(`${JSON.stringify({ ...event, session_id: sessionId })}\n`);
}

function emitMessage(role: "assistant" | "user", content: object[]): void {
  emit({ type: role, message: { role, content }, parent_tool_use_id: null });
}

function emitResult(): void {
  emit({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    total_cost_usd: costUsd,
    modelUsage: {
      [MODEL]: {
        ...tokens,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUSD: costUsd,
      },
    },
  });
}

async function waitForRelease(): Promise<void> {
  while (!existsSync(`${requiredEnv("FAKE_CLAUDE_RECORD")}.release`)) {
    await delay(RELEASE_POLL_MS);
  }
}

function freezeUntilRelease(): void {
  const never = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(`${requiredEnv("FAKE_CLAUDE_RECORD")}.release`)) {
    Atomics.wait(never, 0, 0, RELEASE_POLL_MS);
  }
}

async function callBoard(tool: string, input: object): Promise<string> {
  if (board === undefined) {
    const { BoardClient } = await import("./board-client.ts");
    board = await BoardClient.fromConfig(readOption("--mcp-config") ?? "");
  }
  const { isError, text } = await board.call(tool, input);
  record({ kind: "board", agent, tool, isError, text });
  return text;
}

function spawnToolProcess(stdout: "ignore" | "inherit"): void {
  const { pid } = spawn("sleep", ["120"], { detached: true, stdio: ["ignore", stdout, "ignore"] });
  if (pid !== undefined) {
    record({ kind: "spawn", pid });
  }
}

async function runStep(step: Step): Promise<void> {
  switch (step.do) {
    case "say":
      emitMessage("assistant", [{ type: "text", text: step.text }]);
      return;
    case "tool": {
      const id = `toolu_${randomUUID()}`;
      emitMessage("assistant", [{ type: "tool_use", id, name: step.name, input: step.input }]);
      await delay(step.ms);
      if (step.hold) {
        await waitForRelease();
      }
      emitMessage("user", [{ type: "tool_result", tool_use_id: id, content: "ok" }]);
      return;
    }
    case "board": {
      const id = `toolu_${randomUUID()}`;
      const name = `mcp__board__${step.tool}`;
      emitMessage("assistant", [{ type: "tool_use", id, name, input: step.input }]);
      const content = await callBoard(step.tool, step.input);
      emitMessage("user", [{ type: "tool_result", tool_use_id: id, content }]);
      return;
    }
    case "freeze":
      freezeUntilRelease();
      return;
    case "hold":
      await waitForRelease();
      return;
    case "spawn":
      spawnToolProcess(step.stdout);
      return;
    case "wait":
      await delay(step.ms);
      return;
    case "spend":
      costUsd += step.costUsd;
      tokens.inputTokens += step.inputTokens;
      tokens.outputTokens += step.outputTokens;
      return;
    case "print":
      process.stdout.write(`${step.line}\n`);
      return;
    case "exit":
      process.exit(step.code);
      return;
    default:
      step satisfies never;
  }
}

async function runTurn(steps: Step[]): Promise<void> {
  emit({ type: "system", subtype: "init", model: MODEL, cwd: process.cwd(), tools: [] });
  for (const step of steps) {
    await runStep(step);
  }
  emitResult();
}

async function serve(scenario: Scenario): Promise<void> {
  record({
    kind: "start",
    pid: process.pid,
    args: process.argv.slice(2),
    envNames: Object.keys(process.env).toSorted(),
    noProxy: [process.env["NO_PROXY"], process.env["no_proxy"]],
    cwd: process.cwd(),
    tmpdir: tmpdir(),
  });
  if (scenario.ignoreSigterm) {
    process.on("SIGTERM", () => record({ kind: "sigterm" }));
  }
  const { turns: script } = agent === LEAD ? scenario : (scenario.peers[agent] ?? { turns: [] });
  const turns = script.values();
  let running = Promise.resolve();
  for await (const line of createInterface({ input: process.stdin })) {
    record({ kind: "stdin", agent, line });
    running = running.then(() => runTurn(turns.next().value ?? []));
  }
  await running;
}

const scenario = scenarioSchema.parse(
  JSON.parse(readFileSync(requiredEnv("FAKE_CLAUDE_SCENARIO"), "utf8")),
);

if (process.argv.includes("--version")) {
  console.log(scenario.version);
} else {
  await serve(scenario);
}
