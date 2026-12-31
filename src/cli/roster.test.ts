import { describe, expect, it } from "vitest";

import { isAlive, Operator, waitFor } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";

const SOUL = createSoul("You are tester-1. You test the command line.");
const LONG_TURN = [{ do: "wait" as const, ms: 60_000 }];

async function openLead(operator: Operator) {
  await operator.run("start", "hello", "--spec", operator.writeSpec("1. Hello."));
  await operator.waitForState("hello", "idle");
  return operator.openBoardAs("hello", "lead");
}

const notice = (seq: number, text: string) =>
  `[board #general · supervisor → all · ${seq}]\n│ ${text}`;

async function contentsFor(operator: Operator, agent: string, count: number): Promise<string[]> {
  return (await operator.waitForPosts(agent, count)).map(({ content }) => content);
}

describe.concurrent("a change of the roster", () => {
  it("reaches the other agents as a notice from the supervisor", async () => {
    const dying = [{ do: "exit" as const, code: 9 }];
    await using operator = new Operator({
      peers: { crasher: { turns: [[], dying], resumed: [dying] } },
    });
    await using lead = await openLead(operator);

    await lead.call("spawn", { name: "watcher", soul: SOUL });
    await lead.call("spawn", { name: "tester-1", soul: SOUL });
    await using tester = await operator.openBoardAs("hello", "tester-1");
    await tester.call("done", { summary: "all checks\npass" });
    await contentsFor(operator, "watcher", 2);
    await lead.call("spawn", { name: "tester-2", soul: SOUL });
    await lead.call("retire", { name: "tester-2", reason: "wrong soul" });
    await lead.call("spawn", { name: "crasher", soul: SOUL });
    await lead.call("send", { to: ["crasher"], body: "crash" });

    const about = "You are tester-1. You test the command line.";
    expect(await contentsFor(operator, "watcher", 6)).toEqual([
      notice(2, `joined: tester-1 — ${about}`),
      notice(3, "left: tester-1 (done: all checks pass)"),
      notice(4, `joined: tester-2 — ${about}`),
      notice(5, "left: tester-2 (retired: wrong soul)"),
      notice(6, `joined: crasher — ${about}`),
      notice(8, "left: crasher (dead: exit code 9)"),
    ]);
    expect((await operator.chat("hello")).posts[0]).toMatchObject({
      author: "supervisor",
      room: "#general",
      body: `joined: watcher — ${about}`,
    });
  });

  it("shows in the status, with the agents that are gone", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);

    await lead.call("spawn", { name: "tester-1", soul: SOUL, tools: ["board"] });
    await lead.call("spawn", { name: "tester-2", soul: SOUL });
    await lead.call("retire", { name: "tester-1", reason: "not needed" });

    const { team, agents } = await operator.waitForState("hello", "idle");
    expect(team).toMatchObject({ runningAgents: 2, totalAgents: 3 });
    const soulFirstLine = "Who: You are tester-1. You test the command line.";
    expect(agents).toMatchObject([
      { name: "lead", state: "idle", tools: ["board"] },
      { name: "tester-1", state: "gone", tools: ["board"], soulFirstLine },
      { name: "tester-2", state: "idle", tools: ["board"], soulFirstLine },
    ]);
    expect((await operator.run("status", "hello")).stdout).toContain(soulFirstLine);
  });
});

describe.concurrent("done", () => {
  it("lets the agent finish its turn, so that its cost is counted, and ends it", async () => {
    await using operator = new Operator({
      peers: {
        "tester-1": {
          turns: [
            [
              { do: "board", tool: "done", input: { summary: "tested" } },
              { do: "wait", ms: 300 },
              { do: "spend", costUsd: 0.5, inputTokens: 10, outputTokens: 1 },
            ],
          ],
        },
      },
    });
    await using lead = await openLead(operator);

    await lead.call("spawn", { name: "tester-1", soul: SOUL });

    const { agents } = await operator.waitForStatus(
      "hello",
      "without tester-1",
      (status) => status.agents[1]?.state === "gone",
    );
    expect(agents[1]?.costUsd).toBe(0.5);
    expect(operator.starts().map(({ pid }) => isAlive(pid))).toEqual([true, false]);
  });

  it("takes the agent off the board at once, and retire does not wait for its last turn", async () => {
    await using operator = new Operator({
      peers: {
        "tester-1": {
          turns: [
            [],
            [
              { do: "board", tool: "done", input: { summary: "tested" } },
              { do: "board", tool: "send", input: { to: ["watcher"], body: "bye" } },
              { do: "board", tool: "open_room", input: { members: ["lead"], name: "ghosts" } },
              ...LONG_TURN,
            ],
          ],
        },
      },
    });
    await using lead = await openLead(operator);
    await lead.call("spawn", { name: "watcher", soul: SOUL });
    await lead.call("spawn", { name: "tester-1", soul: SOUL });
    await lead.call("send", { to: ["tester-1"], body: "test it" });
    const calls = await waitFor("the calls of tester-1", async () => {
      const records = operator.records().filter((record) => record.kind === "board");
      return records.length === 3 ? records : undefined;
    });

    const post = await lead.call("send", { to: ["tester-1"], body: "one more" });
    const said = await operator.run("say", "hello", "one more", "--to", "tester-1");
    const { agents } = await operator.status("hello");
    await lead.call("retire", { name: "tester-1", reason: "too slow" });

    expect(calls.map(({ isError }) => isError)).toEqual([false, true, true]);
    expect(calls[1]?.text).toContain("You have left the team");
    expect(post).toMatchObject({ isError: true, text: "There is no agent named tester-1." });
    expect(said).toMatchObject({ status: 1, stderr: "There is no agent named tester-1.\n" });
    expect(agents[2]?.state).toBe("working");
    expect((await operator.status("hello")).agents[2]?.state).toBe("gone");
    const { rooms } = await operator.chat("hello");
    expect(rooms.filter(({ members }) => members.includes("tester-1"))).toEqual([]);
    expect(await contentsFor(operator, "lead", 1)).toEqual([
      notice(4, "left: tester-1 (done: tested)"),
    ]);
  });

  it("is refused for lead, which stays until the team ends", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);

    expect(await lead.call("done", { summary: "bye" })).toMatchObject({ isError: true });
    expect((await operator.status("hello")).team.runningAgents).toBe(1);
  });
});

describe.concurrent("retire", () => {
  it("ends a working agent before it answers, and closes the board to it", async () => {
    await using operator = new Operator({
      ignoreSigterm: true,
      peers: { "tester-1": { turns: [LONG_TURN] } },
    });
    await using lead = await openLead(operator);
    await lead.call("spawn", { name: "tester-1", soul: SOUL });
    await lead.call("send", { to: ["tester-1"], body: "test it" });
    const pid = await waitFor("tester-1", async () => operator.starts()[1]?.pid);

    const answer = await lead.call("retire", { name: "tester-1", reason: "not needed" });

    expect(answer).toMatchObject({ isError: false, output: { name: "tester-1" } });
    expect(isAlive(pid)).toBe(false);
    await expect(operator.openBoardAs("hello", "tester-1")).rejects.toThrow("no valid token");
    const byName = await lead.call("send", { to: ["tester-1"], body: "still there?" });
    const byRoom = await lead.call("send", { room: "dm:lead,tester-1", body: "still there?" });
    expect(byName).toMatchObject({ isError: true, text: "There is no agent named tester-1." });
    expect(byRoom).toMatchObject({ isError: true });
    expect(byRoom.text).toContain("Nobody else is in dm:lead,tester-1");
  });

  it("refuses lead and an agent that is not running", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);

    const itself = await lead.call("retire", { name: "lead", reason: "tired" });
    const nobody = await lead.call("retire", { name: "nobody", reason: "who?" });

    expect(itself.text).toContain("cannot retire lead");
    expect(nobody.text).toBe("There is no running agent named nobody.");
  });
});

describe.concurrent("stop --now", () => {
  it("ends every agent, also one that is just starting, and posts nothing", async () => {
    await using operator = new Operator({ peers: { one: { turns: [LONG_TURN] } } });
    await using lead = await openLead(operator);
    await lead.call("spawn", { name: "one", soul: SOUL });

    const late = lead.call("spawn", { name: "two", soul: SOUL }).catch(() => undefined);
    const stopped = await operator.run("stop", "hello", "--now");
    await late;

    expect(stopped.status).toBe(0);
    const { team, agents } = await operator.status("hello");
    expect(team).toMatchObject({ state: "stopped", runningAgents: 0 });
    expect(agents.every(({ state }) => state === "gone")).toBe(true);
    expect(operator.starts().filter(({ pid }) => isAlive(pid))).toEqual([]);
    const { posts } = await operator.chat("hello");
    expect(posts.filter(({ body }) => body.startsWith("left:"))).toEqual([]);
  });
});
