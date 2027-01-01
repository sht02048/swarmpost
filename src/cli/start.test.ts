import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { isAlive, Operator, waitFor } from "../../test/operator.ts";
import { teamOutputSchema } from "../contract/index.ts";

const SPEC = "# Goal\n\n1. Print hello.\n2. Print bye.\n";
const ONE_HELD_TOOL = [
  { do: "tool" as const, name: "Bash", hold: true },
  { do: "spend" as const, costUsd: 0.25, inputTokens: 40, outputTokens: 2 },
];

const userMessageSchema = z.object({
  type: z.literal("user"),
  message: z.object({ role: z.literal("user"), content: z.string() }),
});

function readFilesBelow(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));
}

describe.concurrent("start --spec", () => {
  it("returns while the lead works, and the lead becomes idle when its turn ends", async () => {
    await using operator = new Operator({ turns: [ONE_HELD_TOOL] });

    const { status, stdout, stderr } = await operator.run(
      "start",
      "hello",
      "--spec",
      operator.writeSpec(SPEC),
      "--json",
    );

    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(teamOutputSchema.parse(JSON.parse(stdout)).team.name).toBe("hello");
    const working = await operator.waitForStatus(
      "hello",
      "using Bash",
      ({ agents }) => agents[0]?.currentTool === "Bash",
    );
    expect(working.team).toMatchObject({
      state: "working",
      supervisor: "running",
      runningAgents: 1,
      totalAgents: 1,
      endedAt: null,
    });
    expect(working.agents).toMatchObject([{ name: "lead", state: "working" }]);

    operator.release();
    const idle = await operator.waitForState("hello", "idle");
    expect(idle.agents).toMatchObject([
      {
        name: "lead",
        state: "idle",
        currentTool: null,
        costUsd: 0.25,
        tokens: { input: 40, output: 2, cacheRead: 0, cacheCreation: 0 },
      },
    ]);
  });

  it("keeps following the lead past output that it does not know", async () => {
    const subagentTool = {
      type: "assistant",
      parent_tool_use_id: "toolu_1",
      message: { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "Grep" }] },
    };
    await using operator = new Operator({
      turns: [
        [
          { do: "print", line: "not JSON" },
          { do: "print", line: '{"type":"made_up","value":1}' },
          {
            do: "print",
            line: '{"type":"assistant","message":{"content":[{"type":"new_block"}]}}',
          },
          { do: "print", line: JSON.stringify(subagentTool) },
          { do: "hold" },
        ],
      ],
    });

    await operator.run("start", "hello", "--spec", operator.writeSpec(SPEC));

    const working = await operator.waitForState("hello", "working");
    expect(working.agents[0]?.currentTool).toBeNull();
    operator.release();
    await operator.waitForState("hello", "idle");
  });

  it("shows the version, the reference, the limits, and the spec copy in the status", async () => {
    await using operator = new Operator({ version: "1.2.3 (Fake Claude)" });
    const spec = operator.writeSpec(SPEC);

    await operator.run(
      "start",
      "hello",
      "--spec",
      spec,
      "--ref",
      "ACME-7: a & b",
      "--max-agents",
      "2",
      "--max-total",
      "5",
      "--hours",
      "1.5",
      "--idle-minutes",
      "5",
    );

    const { team } = await operator.waitForState("hello", "idle");
    expect(team).toMatchObject({
      ref: "ACME-7: a & b",
      claudeVersion: "1.2.3 (Fake Claude)",
      limits: { maxAgents: 2, maxTotal: 5, hours: 1.5, idleMinutes: 5 },
    });
    expect(readFileSync(team.spec, "utf8")).toBe(SPEC);
    expect(statSync(team.spec).mode & 0o222).toBe(0);
  });

  it("names the team after the spec file and keeps the names apart", async () => {
    await using operator = new Operator();
    const spec = operator.writeSpec(SPEC, "Big Goal_v2.md");

    await operator.run("start", "--spec", spec);
    await operator.run("start", "--spec", spec);

    expect((await operator.list()).teams.map(({ name }) => name)).toEqual([
      "big-goal-v2",
      "big-goal-v2-2",
    ]);
  });

  it("keeps the Mac awake for as long as the supervisor runs", async () => {
    await using operator = new Operator();

    await operator.run("start", "hello", "--spec", operator.writeSpec(SPEC));

    await operator.waitForState("hello", "idle");
    const [call = ""] = operator.caffeinateCalls();
    expect(call).toMatch(/^-w \d+$/);
    expect(isAlive(Number(call.slice(3)))).toBe(true);
    await operator.run("stop", "hello", "--now");
    const ended = await waitFor("the supervisor to end", async () =>
      isAlive(Number(call.slice(3))) ? undefined : true,
    );
    expect(ended).toBe(true);
  });
});

describe.concurrent("the lead process", () => {
  it("starts with its own session, settings, prompt, and temp folder", async () => {
    await using operator = new Operator();

    await operator.run("start", "hello", "--spec", operator.writeSpec(SPEC));
    await operator.waitForState("hello", "idle");

    const [start] = operator.starts();
    const args = start?.args ?? [];
    const valueOf = (name: string) => args[args.indexOf(name) + 1] ?? "";
    expect(args).toEqual(
      expect.arrayContaining(["-p", "--strict-mcp-config", "--setting-sources="]),
    );
    expect(valueOf("--input-format")).toBe("stream-json");
    expect(valueOf("--output-format")).toBe("stream-json");
    expect(z.uuid().safeParse(valueOf("--session-id")).success).toBe(true);
    expect(statSync(valueOf("--settings")).isFile()).toBe(true);
    const prompt = readFileSync(valueOf("--append-system-prompt-file"), "utf8");
    expect(prompt).toContain("Never ask a human");
    expect(prompt).toContain("longer than a minute in the background");
    expect(prompt).toContain("Who: You are lead");
    expect(prompt).toContain("starts with `[human]`");
    expect(prompt).toContain("`taking <thing>`");
    expect(start?.envNames).toContain("DISABLE_AUTOUPDATER");
    expect(start?.tmpdir).toBe(join(operator.teamsDir, "hello/agents/lead/tmp"));
    expect(start?.cwd).toBe(join(operator.teamsDir, "hello/agents/lead/work"));
  });

  it("gets the whole spec and the plan as its first input, and the input log has it", async () => {
    await using operator = new Operator();

    await operator.run("start", "hello", "--spec", operator.writeSpec(SPEC));
    await operator.waitForState("hello", "idle");

    const lines = operator.stdinLines();
    expect(lines).toHaveLength(1);
    const { content } = userMessageSchema.parse(JSON.parse(lines[0] ?? "")).message;
    expect(content).toContain(SPEC);
    expect(content).toContain(join(operator.teamsDir, "hello/shared/PLAN.md"));
    const log = readFileSync(join(operator.teamsDir, "hello/logs/lead.input.jsonl"), "utf8");
    expect(log).toBe(`${lines[0]}\n`);
  });

  it("does not inherit the operator's other environment variables", async () => {
    await using operator = new Operator();

    await operator.runWith(
      { GITHUB_TOKEN: "made-up", CLAUDECODE: "1", LANG: "C" },
      "start",
      "hello",
      "--spec",
      operator.writeSpec(SPEC),
    );
    await operator.waitForState("hello", "idle");

    const names = operator.starts()[0]?.envNames;
    expect(names).toContain("LANG");
    expect(names).not.toContain("GITHUB_TOKEN");
    expect(names).not.toContain("CLAUDECODE");
  });
});

describe.concurrent("the proxy exceptions of the lead", () => {
  it.each([
    [{}, ["127.0.0.1", "127.0.0.1"]],
    [{ NO_PROXY: "a.example.com" }, ["a.example.com,127.0.0.1", "a.example.com,127.0.0.1"]],
    [
      { NO_PROXY: "a.example.com", no_proxy: "" },
      ["a.example.com,127.0.0.1", "a.example.com,127.0.0.1"],
    ],
    [{ no_proxy: "b.example.com" }, ["b.example.com,127.0.0.1", "b.example.com,127.0.0.1"]],
    [
      { NO_PROXY: "a.example.com", no_proxy: "b.example.com" },
      ["a.example.com,127.0.0.1", "b.example.com,127.0.0.1"],
    ],
  ])("keep the operator's %j and add the board", async (environment, expected) => {
    await using operator = new Operator();

    await operator.runWith(environment, "start", "hello", "--spec", operator.writeSpec(SPEC));
    await operator.waitForState("hello", "idle");

    expect(operator.starts()[0]?.noProxy).toEqual(expected);
  });
});

describe.concurrent("the subscription token", () => {
  it("reaches the lead's environment and no file of the team", async () => {
    await using operator = new Operator();
    operator.writeSecret("claude-oauth-token", "made-up-token\n", 0o600);

    await operator.run("start", "hello", "--spec", operator.writeSpec(SPEC));
    await operator.waitForState("hello", "idle");

    expect(operator.starts()[0]?.envNames).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    const files = readFilesBelow(join(operator.teamsDir, "hello"));
    expect(files.filter((text) => text.includes("made-up-token"))).toEqual([]);
  });

  it("is left out when there is no token file", async () => {
    await using operator = new Operator();

    await operator.run("start", "hello", "--spec", operator.writeSpec(SPEC));
    await operator.waitForState("hello", "idle");

    expect(operator.starts()[0]?.envNames).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("fails the team when other users can read the token file", async () => {
    await using operator = new Operator();
    operator.writeSecret("claude-oauth-token", "made-up-token", 0o644);

    await operator.run("start", "hello", "--spec", operator.writeSpec(SPEC));

    const { team } = await operator.waitForState("hello", "failed");
    expect(team.failure).toContain("chmod 600");
    expect(operator.starts()).toEqual([]);
  });
});
