import { describe, expect, it } from "vitest";

import { isAlive, Operator } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";
import { type Report, statusOutputSchema } from "../contract/index.ts";

const REPORT: Report = {
  summary: "The command prints hello.",
  items: [
    { spec: "1. Print hello", status: "done" },
    { spec: "2. Publish it", status: "not_done", note: "There is no registry key." },
  ],
  deviations: ["The greeting is in English."],
  prs: [],
};

const call = (tool: string, input: object) => ({ do: "board" as const, tool, input: { ...input } });
const spawn = (name: string) => call("spawn", { name, soul: createSoul("You build.") });
const finish = (report: object = REPORT) => call("finish", { report });

const start = (operator: Operator) =>
  operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));

describe.concurrent("finish", () => {
  it("tells every agent, ends them all, and leaves the report", async () => {
    await using operator = new Operator({ turns: [[spawn("one"), spawn("two")], [finish()]] });
    await start(operator);
    await operator.waitForStatus(
      "hello",
      "idle with three agents",
      ({ team }) => team.state === "idle" && team.runningAgents === 3,
    );

    await operator.run("say", "hello", "Finish now.");
    const waited = await operator.run("status", "hello", "--wait", "--json");

    expect(waited.status).toBe(0);
    const { team, agents } = statusOutputSchema.parse(JSON.parse(waited.stdout));
    expect(team).toMatchObject({
      state: "finished",
      failure: null,
      supervisor: "none",
      runningAgents: 0,
      report: REPORT,
    });
    expect(team.endedAt).not.toBeNull();
    expect(agents.map(({ state }) => state)).toEqual(["gone", "gone", "gone"]);
    expect(operator.starts()).toHaveLength(3);
    expect(operator.starts().filter(({ pid }) => isAlive(pid))).toEqual([]);
    for (const agent of ["one", "two"]) {
      expect(operator.stdinLines(agent).at(-1)).toContain("Finished: lead has closed the team");
      expect(operator.readLog("hello", `${agent}.input.jsonl`)).toContain("Finished: lead");
    }
    expect(operator.readReport("hello")).toEqual(REPORT);
    const text = operator.readReportText("hello");
    expect(text).toContain("- **Done:** 1. Print hello\n");
    expect(text).toContain("- **Not done:** 2. Publish it (There is no registry key.)\n");
    expect(text).toContain("- The greeting is in English.\n");
    expect((await operator.run("status", "hello")).stdout).toContain(text.trimEnd());
  });

  it("refuses an item that is not done without a reason, and the team goes on", async () => {
    await using operator = new Operator({
      turns: [[finish({ ...REPORT, items: [{ spec: "2. Publish it", status: "not_done" }] })]],
    });
    await start(operator);

    const { team } = await operator.waitForState("hello", "idle");

    expect(team.report).toBeUndefined();
    const [answer] = operator.records().filter((record) => record.kind === "board");
    expect(answer).toMatchObject({ tool: "finish", isError: true });
    expect(answer?.text).toContain("why this item is not done");
  });

  it("closes the team to another report and to new agents", async () => {
    await using operator = new Operator({
      turns: [[finish(), finish({ ...REPORT, summary: "Another." }), spawn("late")]],
    });
    await start(operator);

    const { team } = await operator.waitForState("hello", "finished");

    expect(team.report).toEqual(REPORT);
    expect(team.totalAgents).toBe(1);
    const answers = operator.records().filter((record) => record.kind === "board");
    expect(answers.map(({ isError }) => isError)).toEqual([false, true, true]);
  });
});

describe.concurrent("status --wait", () => {
  it("returns only when the team has ended, whose folder can then be deleted", async () => {
    await using operator = new Operator();
    await start(operator);
    await operator.waitForState("hello", "idle");
    let returned = false;

    const waiting = operator.run("status", "hello", "--wait", "--json").then((result) => {
      returned = true;
      return result;
    });
    await operator.status("hello");
    await operator.status("hello");
    expect(returned).toBe(false);
    await operator.run("stop", "hello", "--now");

    const { stdout } = await waiting;
    expect(statusOutputSchema.parse(JSON.parse(stdout)).team.state).toBe("stopped");
    expect((await operator.run("clean", "hello")).status).toBe(0);
  });

  it("refuses a team that was not started", async () => {
    await using operator = new Operator();
    await operator.run("new", "hello", "--spec", operator.writeSpec("1. Print hello."));

    expect(await operator.run("status", "hello", "--wait")).toMatchObject({
      status: 1,
      stderr: "Team hello has not been started.\n",
    });
  });
});
