import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";

import { isAlive, Operator, waitFor } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";

const IDLE_MS = 1_200;
const IDLE_MINUTES = IDLE_MS / 60_000;
const CONFIG = `idleMinutes = ${IDLE_MINUTES}`;
const QUESTION = "Finish with a report, or post the next work.";

const start = (operator: Operator, ...options: string[]) =>
  operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."), ...options);

const questions = (operator: Operator) =>
  operator.postsGivenTo("lead").filter(({ content }) => content.includes(QUESTION));

const waitForQuestion = (operator: Operator) =>
  operator.waitUntilGiven("lead", ({ content }) => content.includes(QUESTION));

describe.concurrent("a team in which everyone is idle", () => {
  it("asks lead once, by DM from supervisor, and again only after new work", async () => {
    await using operator = new Operator({ turns: [[], [], [{ do: "tool", name: "Bash" }]] });
    operator.writeConfig(CONFIG);
    await start(operator);

    await waitForQuestion(operator);
    await delay(IDLE_MS * 3);

    expect(questions(operator)).toHaveLength(1);
    expect(questions(operator)[0]?.content).toMatch(
      /^\[board DM · supervisor → lead · 1\]\n│ Every/,
    );
    expect((await operator.status("hello")).team.state).toBe("idle");

    await operator.run("say", "hello", "Run the tests again.");
    await operator.waitForStatus("hello", "asked again", () => questions(operator).length === 2);
    await delay(IDLE_MS * 2);
    expect(questions(operator)).toHaveLength(2);
  });

  it("is not asked while one agent works, and the team is working until then", async () => {
    const spawn = { name: "builder", soul: createSoul("You build.") };
    await using operator = new Operator({
      turns: [[{ do: "board", tool: "spawn", input: spawn }]],
      peers: { builder: { turns: [[{ do: "hold" }]] } },
    });
    operator.writeConfig(CONFIG);
    await start(operator);
    await operator.waitForStatus(
      "hello",
      "waiting for builder",
      ({ agents }) => agents.map(({ state }) => state).join() === "idle,working",
    );

    await delay(IDLE_MS * 2);
    expect(questions(operator)).toHaveLength(0);
    expect((await operator.status("hello")).team.state).toBe("working");

    operator.release();
    await operator.waitForState("hello", "idle");
    await waitForQuestion(operator);
  });

  it("is asked after the team's own --idle-minutes, also when it was resumed", async () => {
    await using operator = new Operator();
    operator.writeConfig("idleMinutes = 600");
    await start(operator, "--idle-minutes", String(IDLE_MINUTES));
    const question = `Everyone has been idle for ${IDLE_MINUTES} minutes. ${QUESTION}`;

    await waitForQuestion(operator);
    expect(questions(operator)[0]?.content).toContain(question);

    await operator.killSupervisor("hello");
    expect((await operator.run("resume", "hello")).status).toBe(0);

    await waitFor("the question after the resume", async () =>
      operator
        .inputsOfRun("lead", 1)
        .find((line) => line.includes("supervisor → lead · 2]") && line.includes(question)),
    );
    expect((await operator.status("hello")).team.limits.idleMinutes).toBe(IDLE_MINUTES);
  });
});

describe.concurrent("a team from before --idle-minutes", () => {
  async function createEarlierTeam(operator: Operator): Promise<void> {
    await operator.run("new", "hello", "--spec", operator.writeSpec("1. Print hello."));
    const path = join(operator.teamsDir, "hello/team.json");
    const earlier = readFileSync(path, "utf8").replace(/,\s*"idleMinutes": \d+/, "");
    expect(earlier).not.toContain("idleMinutes");
    writeFileSync(path, earlier);
  }

  it("is asked after the time in the config file", async () => {
    await using operator = new Operator();
    await createEarlierTeam(operator);
    operator.writeConfig(CONFIG);

    expect((await operator.status("hello")).team.limits.idleMinutes).toBe(IDLE_MINUTES);
    await operator.run("start", "hello");
    await waitForQuestion(operator);
  });

  it("keeps its report when the config file is broken at its end", async () => {
    const report = {
      summary: "It prints hello.",
      items: [{ spec: "1. Print hello.", status: "done" }],
      deviations: [],
      prs: [],
    };
    await using operator = new Operator({
      turns: [[{ do: "hold" }, { do: "board", tool: "finish", input: { report } }]],
    });
    await createEarlierTeam(operator);
    await operator.run("start", "hello");
    await operator.waitForState("hello", "working");

    const call = await waitFor("caffeinate", async () => operator.caffeinateCalls()[0]);
    operator.writeConfig("idleMinutes = ");
    operator.release();
    await waitFor("the supervisor to end", async () =>
      isAlive(Number(call.slice(3))) ? undefined : true,
    );
    operator.writeConfig("");

    expect((await operator.status("hello")).team).toMatchObject({ state: "finished", report });
  });
});
