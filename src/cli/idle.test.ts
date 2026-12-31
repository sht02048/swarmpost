import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";

const IDLE_MS = 1_200;
const CONFIG = `idleMinutes = ${IDLE_MS / 60_000}`;
const QUESTION = "Finish with a report, or post the next work.";

const start = (operator: Operator) =>
  operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));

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
});
