import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { BoardClient } from "../../test/board-client.ts";
import { Operator } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";
import { createChannelOutputSchema, roomsOutputSchema } from "../contract/index.ts";

describe("the tools of lead", () => {
  let operator: Operator;
  let lead: BoardClient;
  let builder: BoardClient;

  beforeAll(async () => {
    operator = new Operator();
    await operator.startCrew("hello", ["builder", "tester"]);
    lead = await operator.openBoardAs("hello", "lead");
    builder = await operator.openBoardAs("hello", "builder");
  });

  afterAll(() => operator[Symbol.asyncDispose]());

  async function roomNames(client: BoardClient): Promise<string[]> {
    const { output } = await client.call("rooms", {});
    return roomsOutputSchema.parse(output).rooms.map(({ name }) => name);
  }

  it.each([
    ["spawn", { name: "helper", soul: createSoul("You help."), tools: [] }],
    ["retire", { name: "tester", reason: "in my way" }],
    ["create_channel", { name: "#mine" }],
    ["finish", { report: { summary: "Done.", items: [{ spec: "1", status: "done" }] } }],
  ])("refuse %s from another agent", async (tool, input) => {
    await expect(builder.call(tool, input)).rejects.toThrow(`Tool ${tool} not found`);

    const { team } = await operator.status("hello");
    expect(team).toMatchObject({ state: "idle", runningAgents: 3, totalAgents: 3 });
    expect(await roomNames(lead)).not.toContain("#mine");
  });

  it("create a channel for some agents, which the others cannot use", async () => {
    const { output } = await lead.call("create_channel", { name: "#review", members: ["tester"] });

    expect(createChannelOutputSchema.parse(output).room).toEqual({
      name: "#review",
      kind: "channel",
      members: ["lead", "tester"],
    });
    expect(await roomNames(builder)).not.toContain("#review");
    expect(await builder.call("send", { room: "#review", body: "hi" })).toMatchObject({
      isError: true,
    });
  });

  it("create a channel for everyone, which a later agent is in too", async () => {
    await lead.call("create_channel", { name: "#news" });
    await lead.call("send", { room: "#news", body: "first news" });
    await lead.call("spawn", { name: "late", soul: createSoul("You are late.") });
    await using late = await operator.openBoardAs("hello", "late");

    expect(await roomNames(builder)).toContain("#news");
    expect(await roomNames(late)).toEqual(["#general", "#news"]);
    await operator.waitForStatus(
      "hello",
      "with late",
      () => operator.stdinLines("late").length > 0,
    );
    expect(operator.stdinLines("late")[0]).toContain("[board #news · lead → all ·");
  });

  it.each([
    ["a name without #", { name: "design" }, "must be #"],
    ["a name that is taken", { name: "#general" }, "already a channel named #general"],
    ["a member that does not exist", { name: "#x", members: ["nobody"] }, "no agent named nobody"],
  ])("refuse a channel with %s", async (_, input, message) => {
    const answer = await lead.call("create_channel", input);

    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(message);
  });
});
