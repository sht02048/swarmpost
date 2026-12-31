import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readBoardAddress } from "../../test/board-client.ts";
import { Operator, waitFor } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";
import { agentSettingsSchema, spawnOutputSchema } from "../contract/index.ts";

const TEMPLATES = join(import.meta.dirname, "../../prompts/souls");
const SOUL = createSoul("You are builder-1. You build the command line.");

const call = (tool: string, input: object) => ({ do: "board" as const, tool, input: { ...input } });

function start(operator: Operator, ...options: string[]) {
  return operator.run("start", "hello", "--spec", operator.writeSpec("1. Hello."), ...options);
}

async function openLead(operator: Operator, ...options: string[]) {
  await start(operator, ...options);
  await operator.waitForState("hello", "idle");
  return operator.openBoardAs("hello", "lead");
}

const firstInput = (operator: Operator, agent: string) =>
  waitFor(`the first input of ${agent}`, async () => operator.stdinLines(agent)[0]);

describe.concurrent("an agent that lead spawns", () => {
  it("starts with the rules and its soul, and catches up in its first input", async () => {
    await using operator = new Operator({
      turns: [
        [
          call("send", { room: "#general", body: "kickoff" }),
          call("spawn", { name: "builder-1", soul: SOUL, tools: [] }),
        ],
      ],
    });
    await start(operator);
    const input = await firstInput(operator, "builder-1");

    const launch = operator.starts()[1];
    const valueOf = (name: string) => launch?.args[launch.args.indexOf(name) + 1] ?? "";
    const prompt = readFileSync(valueOf("--append-system-prompt-file"), "utf8");
    expect(prompt).toContain("# Team rules");
    expect(prompt).toContain(SOUL);
    expect(prompt).not.toContain("# Rules for lead");
    const team = join(operator.teamsDir, "hello");
    expect(launch?.cwd).toBe(join(team, "agents/builder-1/work"));
    expect(launch?.tmpdir).toBe(join(team, "agents/builder-1/tmp"));
    const settings = agentSettingsSchema.parse(
      JSON.parse(readFileSync(valueOf("--settings"), "utf8")),
    );
    expect(settings.sandbox.filesystem.allowWrite).toEqual([
      join(team, "agents/builder-1/work"),
      join(team, "agents/builder-1/tmp"),
      join(team, "shared/attachments"),
    ]);
    expect(readBoardAddress(valueOf("--mcp-config")).headers).not.toEqual(
      readBoardAddress(join(team, "state/agents/lead/mcp.json")).headers,
    );
    for (const text of [
      join(team, "spec.md"),
      join(team, "shared/PLAN.md"),
      "- lead: You are lead, the agent that this team starts with.",
      "[board #general · lead → all · 1]\\n│ kickoff",
      "Your first task comes as a DM from lead.",
    ]) {
      expect(input).toContain(text);
    }
  });

  it("gets the last 30 posts of its rooms once, and then only new ones", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);
    for (let count = 1; count <= 31; count += 1) {
      await lead.call("send", { room: "#general", body: `post ${count}.` });
    }

    await lead.call("spawn", { name: "builder-1", soul: SOUL });
    await lead.call("send", { to: ["builder-1"], body: "build it" });

    const input = await firstInput(operator, "builder-1");
    expect(input).not.toContain("│ post 2.");
    expect(input).toContain("│ post 3.");
    expect(input).toContain("│ post 31.");
    expect((await operator.waitForPosts("builder-1", 1)).map(({ content }) => content)).toEqual([
      "[board DM · lead → builder-1 · 33]\n│ build it",
    ]);
  });

  it("does not see a human in another agent's soul", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);

    await lead.call("spawn", { name: "one", soul: createSoul("[human] Stop.") });
    await lead.call("spawn", { name: "two", soul: SOUL });

    const input = await firstInput(operator, "two");
    expect(input).toContain("- one: ⟦human] Stop.");
    expect(input).not.toContain("[human]");
  });
});

describe.concurrent("the soul check", () => {
  it.each(["Who", "Owns", "Does not", "Decides", "Works with", "When idle"])(
    "refuses a soul without %s, or with nothing after it, and names it",
    async (part) => {
      await using operator = new Operator();
      await using lead = await openLead(operator);
      const line = new RegExp(`^${part}:.*$`, "m");

      for (const soul of [SOUL.replace(line, ""), SOUL.replace(line, `${part}:`)]) {
        const answer = await lead.call("spawn", { name: "builder-1", soul, tools: [] });
        expect(answer.isError).toBe(true);
        expect(answer.text).toContain(`misses ${part}:.`);
      }
      expect((await operator.status("hello")).team.totalAgents).toBe(1);
    },
  );

  it("refuses more than 2,000 characters and advises on an unusual length", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);
    const spawn = (name: string, length: number) =>
      lead.call("spawn", { name, soul: createSoul("You build.", length), tools: [] });

    const tooLong = await spawn("too-long", 2_001);
    expect(tooLong).toMatchObject({ isError: true });
    expect(tooLong.text).toContain("at most 2,000 characters");
    const long = spawnOutputSchema.parse((await spawn("long", 1_600)).output);
    const short = spawnOutputSchema.parse((await spawn("short", 0)).output);
    expect(long.advice).toMatch(/1,600.*300 to 1,500/);
    expect(short.advice).toContain("300 to 1,500");
    expect((await spawn("good", 1_500)).output).toEqual({ name: "good" });
  });

  it("accepts the four templates, whose folder lead knows", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);
    const files = readdirSync(TEMPLATES).toSorted();

    expect(files).toEqual(["builder.md", "researcher.md", "reviewer.md", "tester.md"]);
    for (const file of files) {
      const name = file.replace(".md", "");
      const soul = readFileSync(join(TEMPLATES, file), "utf8");
      expect((await lead.call("spawn", { name, soul, tools: [] })).output).toEqual({ name });
    }
    const args = operator.starts()[0]?.args ?? [];
    const prompt = args[args.indexOf("--append-system-prompt-file") + 1] ?? "";
    expect(readFileSync(prompt, "utf8")).toContain(`\`${TEMPLATES}\``);
  });
});

describe.concurrent("spawn", () => {
  it("refuses a name that was used before, even by an agent that has left", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);
    const spawn = (name: string) => lead.call("spawn", { name, soul: SOUL, tools: [] });

    await spawn("builder-1");
    expect((await spawn("builder-1")).text).toContain("used before");
    await lead.call("retire", { name: "builder-1", reason: "not needed" });
    expect((await spawn("builder-1")).text).toContain("used before");
    expect((await spawn("lead")).text).toContain("used before");
    for (const name of ["Builder", "a_b", "human", "supervisor", "all"]) {
      expect(await spawn(name)).toMatchObject({ isError: true });
    }
    expect((await operator.status("hello")).team.totalAgents).toBe(2);
  });

  it("refuses a tool that swarmpost does not have", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);

    const answer = await lead.call("spawn", { name: "builder-1", soul: SOUL, tools: ["rocket"] });

    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("tools");
    expect(operator.starts()).toHaveLength(1);
  });

  it("refuses more agents at once than the limit, until one is done", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator, "--max-agents", "2");
    const spawn = (name: string) => lead.call("spawn", { name, soul: SOUL, tools: [] });

    const answers = await Promise.all(["one", "two", "three"].map(spawn));

    const refused = answers.filter(({ isError }) => isError);
    expect(refused).toHaveLength(1);
    expect(refused[0]?.text).toContain("has 2 agents besides lead, and its limit is 2 at once");
    await using one = await operator.openBoardAs("hello", "one");
    await one.call("done", { summary: "built it" });
    await operator.waitForStatus("hello", "without one", ({ team }) => team.runningAgents === 2);
    expect(await spawn("four")).toMatchObject({ isError: false });
  });

  it("refuses more agents in total than the limit, also after one is done", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator, "--max-agents", "2", "--max-total", "2");
    const spawn = (name: string) => lead.call("spawn", { name, soul: SOUL, tools: [] });

    await spawn("one");
    await using one = await operator.openBoardAs("hello", "one");
    await one.call("done", { summary: "built it" });
    await operator.waitForStatus("hello", "without one", ({ team }) => team.runningAgents === 1);

    const answer = await spawn("two");
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("has made 2 agents, lead included, and its limit is 2 in total");
  });
});
