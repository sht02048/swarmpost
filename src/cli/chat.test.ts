import { describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";

describe.concurrent("chat", () => {
  it("prints the posts after a number and all rooms, and the status has the last number", async () => {
    await using operator = new Operator();
    await operator.startCrew("hello", ["builder"]);
    await using lead = await operator.openBoardAs("hello", "lead");
    await using builder = await operator.openBoardAs("hello", "builder");

    expect((await operator.status("hello")).team.lastSeq).toBe(0);
    await lead.call("send", { room: "#general", body: "one" });
    await builder.call("send", { to: ["lead"], body: "two", reply_to: 1 });
    await lead.call("send", { room: "#general", to: ["builder"], body: "three" });

    const all = await operator.chat("hello");
    expect(all.posts.map(({ seq }) => seq)).toEqual([1, 2, 3]);
    const { posts, rooms } = await operator.chat("hello", "--after", "1");
    expect(posts).toMatchObject([
      {
        seq: 2,
        room: "dm:builder,lead",
        author: "builder",
        to: ["lead"],
        body: "two",
        reply_to: 1,
        attachments: [],
      },
      { seq: 3, room: "#general", author: "lead", to: ["builder"], body: "three", reply_to: null },
    ]);
    expect(rooms).toEqual([
      { name: "#general", kind: "channel", members: ["lead", "builder"] },
      { name: "dm:builder,lead", kind: "dm", members: ["builder", "lead"] },
    ]);
    expect((await operator.chat("hello", "--after", "3")).posts).toEqual([]);
    expect((await operator.status("hello")).team.lastSeq).toBe(3);
  });

  it("prints text without the terminal controls of a post, also after the team ended", async () => {
    await using operator = new Operator({
      turns: [[{ do: "board", tool: "send", input: { room: "#general", body: "a\u001b[2Jb\nc" } }]],
    });
    await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));
    await operator.waitForState("hello", "idle");
    await operator.run("stop", "hello", "--now");

    const { stdout } = await operator.run("chat", "hello");

    expect(stdout).toMatch(/^1 {2}#general {2}lead → all {2}\S+Z\n {2}a\[2Jb\n {2}c\n$/);
  });

  it("is empty for a team that was not started", async () => {
    await using operator = new Operator();
    await operator.run("new", "hello", "--spec", operator.writeSpec("1. Print hello."));

    expect(await operator.chat("hello")).toMatchObject({ posts: [], rooms: [] });
    expect((await operator.status("hello")).team).not.toHaveProperty("lastSeq");
    expect((await operator.run("chat", "hello")).stdout).toBe("There are no posts.\n");
  });

  it.each(["-1", "1.5", "x", ""])("refuses --after=%s", async (after) => {
    await using operator = new Operator();

    const { status, stderr } = await operator.run("chat", "hello", `--after=${after}`);

    expect({ status, stderr }).toEqual({
      status: 2,
      stderr: "--after must be the number of a post, or 0.\n",
    });
  });
});
