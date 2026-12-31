import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isAlive, Operator, waitFor } from "../../test/operator.ts";
import { teamOutputSchema } from "../contract/index.ts";

const NOTICE = "Stopping: commit and push what you have now, then stop";
const PLAN = `# Plan

| Item | Task                 | Owner   | State       |
| ---- | -------------------- | ------- | ----------- |
| 1    | Print hello \\| bye  | builder | done        |
| 2    | Print it in colour   | builder | partly done |
| 3    | Publish it           | lead    | skipped     |

- [x] Read the spec
- [ ] Write the notes

## Interpretations

- Item 1: the greeting is in English,
  because the spec is.

### Colours

Item 2: any colour will do.

## Notes

- Nothing here.
`;

const start = (operator: Operator, ...options: string[]) =>
  operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."), ...options);

const waitForNotice = (operator: Operator) =>
  operator.waitUntilGiven("lead", ({ content }) => content.includes(NOTICE));

describe.concurrent("stop", () => {
  it("tells every agent to commit and push, ends them after the wait, and reports", async () => {
    await using operator = new Operator({ peers: { builder: { turns: [[], [{ do: "hold" }]] } } });
    operator.writeConfig("stopGraceSeconds = 1.5");
    await operator.startCrew("hello", ["builder"]);
    operator.writePlan("hello", PLAN);
    await operator.run("say", "hello", "Print it twice.");

    const startedAt = Date.now();
    const { status, stdout } = await operator.run("stop", "hello", "--json");

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_500);
    expect(status).toBe(0);
    expect(teamOutputSchema.parse(JSON.parse(stdout)).team.state).toBe("stopped");
    expect(operator.starts()).toHaveLength(2);
    expect(operator.starts().filter(({ pid }) => isAlive(pid))).toEqual([]);
    for (const agent of ["lead", "builder"]) {
      expect(operator.stdinLines(agent).at(-1)).toContain(NOTICE);
      expect(operator.readLog("hello", `${agent}.input.jsonl`)).toContain(NOTICE);
    }
    const { team } = await operator.status("hello");
    expect(team.report).toEqual(operator.readReport("hello"));
    expect(team.report).toMatchObject({
      items: [
        { spec: "1 · Print hello | bye", status: "done" },
        { spec: "2 · Print it in colour", status: "partial" },
        {
          spec: "3 · Publish it",
          status: "not_done",
          note: "State in PLAN.md: skipped, owner: lead",
        },
        { spec: "Read the spec", status: "done" },
        { spec: "Write the notes", status: "not_done" },
      ],
      deviations: [
        "Item 1: the greeting is in English, because the spec is.",
        "Item 2: any colour will do.",
      ],
      prs: [],
    });
    for (const text of [
      "stopped by operator",
      "human: Print it twice.",
      "- builder (gone): last",
    ]) {
      expect(team.report?.summary).toContain(text);
      expect(operator.readReportText("hello")).toContain(text);
    }
  });

  it("gives the agents 60 seconds by default, but does not wait for one that has ended", async () => {
    await using operator = new Operator({ turns: [[], [{ do: "exit", code: 0 }]] });
    await start(operator);
    await operator.waitForState("hello", "idle");

    const { stdout, stderr } = await operator.run("stop", "hello");

    expect(stderr).toBe("The agents get 60 seconds to commit and push.\n");
    expect(stdout).toBe("Team hello is stopped.\n");
  });

  it("reports even when it cannot read the plan", async () => {
    await using operator = new Operator();
    operator.writeConfig("stopGraceSeconds = 0.1");
    await start(operator);
    await operator.waitForState("hello", "idle");
    operator.writePlan("hello", PLAN);
    chmodSync(join(operator.teamsDir, "hello/shared/PLAN.md"), 0o000);

    await operator.run("stop", "hello");

    const { report } = (await operator.status("hello")).team;
    expect(report?.items).toEqual([]);
    expect(report?.summary).toContain("PLAN.md has no tasks that swarmpost can read");
  });

  it("does not promise time to the agents of a team that does not exist", async () => {
    await using operator = new Operator();

    expect((await operator.run("stop", "nobody")).stderr).toBe("There is no team named nobody.\n");
  });

  it("ends at once when stop --now comes during the wait", async () => {
    await using operator = new Operator();
    await start(operator);
    await operator.waitForState("hello", "idle");
    const stopping = operator.run("stop", "hello");
    await waitForNotice(operator);

    expect((await operator.run("stop", "hello", "--now")).status).toBe(0);

    expect((await stopping).stdout).toBe("Team hello is stopped.\n");
    expect((await operator.status("hello")).team.report?.summary).toContain("stopped by operator");
  });

  it("keeps the report that lead writes during the wait", async () => {
    const report = { summary: "Half of it.", items: [{ spec: "1", status: "partial" }] };
    await using operator = new Operator({
      turns: [[], [{ do: "board", tool: "finish", input: { report } }]],
    });
    operator.writeConfig("stopGraceSeconds = 2");
    await start(operator);
    await operator.waitForState("hello", "idle");

    await operator.run("stop", "hello");

    expect((await operator.status("hello")).team).toMatchObject({
      state: "stopped",
      report: { ...report, deviations: ["The team ended early: stopped by operator"] },
    });
  });
});

describe.concurrent("--hours", () => {
  it("ends the team like stop, and the report names the time limit", async () => {
    await using operator = new Operator();
    operator.writeConfig("stopGraceSeconds = 0.5");
    await start(operator, "--hours", "0.001");

    const { team } = await operator.waitForState("hello", "stopped");

    expect(Date.parse(team.endedAt ?? "") - Date.parse(team.startedAt ?? "")).toBeGreaterThan(
      3_600,
    );
    expect((await waitForNotice(operator)).at(-1)?.content).toContain(NOTICE);
    expect(team.report?.summary).toContain("time limit reached");
    const [lead] = operator.starts();
    expect(await waitFor("lead to end", async () => !isAlive(lead?.pid ?? 0) || undefined)).toBe(
      true,
    );
  });

  it("does not end a team whose limit is longer than a timer can count", async () => {
    await using operator = new Operator();
    await start(operator, "--hours", "1000");

    expect((await operator.waitForState("hello", "idle")).team.supervisor).toBe("running");
  });
});
