import { describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";
import { sayOutputSchema } from "../contract/index.ts";

const humanPost = (content: string) => ({
  type: "user",
  parent_tool_use_id: null,
  priority: "now",
  origin: { kind: "human" },
  content,
});

describe.concurrent("say", () => {
  it("reaches the lead as a human's DM right after the start, and the lead can answer", async () => {
    await using operator = new Operator({
      turns: [
        [],
        [{ do: "board", tool: "send", input: { room: "dm:human,lead", body: "Will do." } }],
      ],
    });
    await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));

    const { stdout } = await operator.run("say", "hello", "Skip item 2.\nThanks", "--json");

    expect(sayOutputSchema.parse(JSON.parse(stdout)).post).toEqual({
      seq: 1,
      room: "dm:human,lead",
    });
    expect(await operator.waitForPosts("lead", 1)).toEqual([
      humanPost("[human] DM · 1\nSkip item 2.\nThanks"),
    ]);
    await operator.waitForStatus("hello", "at post 2", ({ team }) => team.lastSeq === 2);
    expect((await operator.chat("hello")).posts).toMatchObject([
      { author: "human", to: ["lead"], body: "Skip item 2.\nThanks" },
      { author: "lead", to: ["human"], body: "Will do." },
    ]);
  });

  it("reaches one agent with --to and everyone in a room with --room", async () => {
    await using operator = new Operator();
    await operator.startCrew("hello", ["builder"]);

    await operator.run("say", "hello", "only you", "--to", "builder");
    await operator.run("say", "hello", "all of you", "--room", "#general");
    await operator.run("say", "hello", "once more", "--room", "general");

    expect(await operator.waitForPosts("builder", 3)).toEqual([
      humanPost("[human] DM · 1\nonly you"),
      humanPost("[human] #general · 2\nall of you"),
      humanPost("[human] #general · 3\nonce more"),
    ]);
    expect(await operator.waitForPosts("lead", 2)).toHaveLength(2);
  });

  it("refuses an agent or a room that does not exist, and a team that does not run", async () => {
    await using operator = new Operator();
    await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));

    expect(await operator.run("say", "hello", "hi", "--to", "nobody")).toMatchObject({
      status: 1,
      stderr: "There is no agent named nobody.\n",
    });
    expect(await operator.run("say", "hello", "hi", "--room", "#nowhere")).toMatchObject({
      status: 1,
      stderr: "There is no room named #nowhere.\n",
    });
    await operator.run("stop", "hello", "--now");
    expect(await operator.run("say", "hello", "hi")).toMatchObject({
      status: 1,
      stderr: "Team hello is not running, so nobody would get this.\n",
    });
    expect((await operator.chat("hello")).posts).toEqual([]);
  });

  it.each([
    ["no text", ["hello"]],
    ["two texts", ["hello", "a", "b"]],
    ["both --to and --room", ["hello", "a", "--to", "lead", "--room", "#general"]],
    ["too long a text", ["hello", "x".repeat(2_001)]],
  ])("fails with a usage error for %s", async (_, args) => {
    await using operator = new Operator();

    expect((await operator.run("say", ...args)).status).toBe(2);
  });
});
