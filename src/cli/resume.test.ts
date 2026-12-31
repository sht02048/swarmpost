import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { readBoardAddress } from "../../test/board-client.ts";
import { isAlive, Operator, waitFor } from "../../test/operator.ts";
import { cloneOf, createOriginal, hubOf, startOn } from "../../test/repository.ts";
import { createSoul } from "../../test/souls.ts";
import { teamOutputSchema } from "../contract/index.ts";

const SOUL = createSoul("You are builder. You build the command line.");

async function start(operator: Operator): Promise<void> {
  await operator.run("start", "hello", "--spec", operator.writeSpec("1. Hello."));
  await operator.waitForState("hello", "idle");
}

const addressOf = (operator: Operator, agent: string) =>
  readBoardAddress(join(operator.teamsDir, "hello/state/agents", agent, "mcp.json"));

const restarted = (operator: Operator, agent: string) =>
  waitFor(`the restarted ${agent}`, async () => operator.inputsOfRun(agent, 1)[0]);

describe.concurrent("resume", () => {
  it("brings back every agent that had not left, on the same board at a new address", async () => {
    await using operator = new Operator({
      ignoreSigterm: true,
      peers: { builder: { turns: [[], [{ do: "hold" }]] } },
    });
    await start(operator);
    await using before = await operator.openBoardAs("hello", "lead");
    for (const name of ["builder", "leaver"]) {
      await before.call("spawn", { name, soul: SOUL });
    }
    await waitFor("leaver", async () => operator.stdinLines("leaver")[0]);
    await before.call("retire", { name: "leaver", reason: "not needed" });
    await before.call("send", { to: ["builder"], body: "hold on" });
    await operator.waitForPosts("builder", 3);
    await before.call("send", { to: ["builder"], body: "not taken in" });
    await operator.waitForPosts("builder", 4);
    const oldAddress = addressOf(operator, "builder");
    const oldRuns = operator.starts();
    await operator.killSupervisor("hello");

    const { status, stdout } = await operator.run("resume", "hello", "--json");

    expect(status).toBe(0);
    expect(teamOutputSchema.parse(JSON.parse(stdout)).team.name).toBe("hello");
    for (const agent of ["lead", "builder"]) {
      expect(await restarted(operator, agent)).toContain("You were restarted.");
      const [first, second] = operator.startsOf(agent).map(({ args }) => args);
      const sessionId = first?.[first.indexOf("--session-id") + 1] ?? "";
      expect(second?.[second.indexOf("--resume") + 1]).toBe(sessionId);
    }
    await waitFor("the post that builder had not taken in", async () =>
      operator.inputsOfRun("builder", 1).find((line) => line.includes("│ not taken in")),
    );
    expect(operator.startsOf("leaver")).toHaveLength(1);
    expect(oldRuns.filter(({ pid }) => isAlive(pid))).toEqual([]);
    const { team, agents } = await operator.waitForState("hello", "idle");
    expect(team).toMatchObject({ supervisor: "running", endedAt: null });
    expect(agents.map(({ state }) => state)).toEqual(["idle", "idle", "gone"]);

    expect(addressOf(operator, "builder")).not.toEqual(oldAddress);
    await using builder = await operator.openBoardAs("hello", "builder");
    const answer = await builder.call("send", { to: ["lead"], body: "I am back" });
    expect(answer).toMatchObject({ isError: false });
    await waitFor("the post for lead", async () =>
      operator.inputsOfRun("lead", 1).find((line) => line.includes("│ I am back")),
    );
    expect((await operator.run("stop", "hello", "--now")).status).toBe(0);
  });

  it("gives the clones the new address of the hub", async () => {
    await using operator = new Operator();
    await startOn(operator, await createOriginal(operator));
    await operator.killSupervisor("hello");

    await operator.run("resume", "hello");
    await restarted(operator, "lead");

    const clone = cloneOf(operator, "lead");
    const commit = await clone.commit({ "hello.txt": "hello\n" });
    await clone.read("push", "--quiet", "origin", "swarm/hello");
    expect(await hubOf(operator).read("rev-parse", "swarm/hello")).toBe(commit);
  });

  it("brings back a team after SIGTERM, also one from before the restart columns", async () => {
    await using operator = new Operator();
    await start(operator);
    await operator.killSupervisor("hello", "SIGTERM");
    using database = new DatabaseSync(join(operator.teamsDir, "hello/state/team.db"));
    for (const column of ["first_input", "conversation_started", "first_port"]) {
      database.exec(`ALTER TABLE agents DROP COLUMN ${column}`);
    }
    expect((await operator.status("hello")).team).toMatchObject({ endedAt: null });

    expect((await operator.run("resume", "hello")).status).toBe(0);

    expect(await restarted(operator, "lead")).toContain("You were restarted.");
  });

  it("can be stopped while it is still checking claude", async () => {
    await using operator = new Operator();
    await start(operator);
    await operator.killSupervisor("hello");
    const checking = join(operator.root, "checking");
    operator.installCommand("slow", `touch '${checking}'; sleep 5; exec claude "$@"`);
    operator.writeConfig('claudeCommand = "slow"');

    const resumed = operator.run("resume", "hello");
    await waitFor("the check", async () => existsSync(checking) || undefined);
    const stopped = await operator.run("stop", "hello", "--now");
    await resumed;

    expect(stopped).toMatchObject({ status: 0, stdout: "Team hello is stopped.\n" });
    expect(operator.startsOf("lead")).toHaveLength(1);
  });

  it("is refused when the supervisor died while it ended the team", async () => {
    await using operator = new Operator();
    await start(operator);
    await operator.killSupervisor("hello");
    using database = new DatabaseSync(join(operator.teamsDir, "hello/state/team.db"));
    database.exec("UPDATE agents SET state = 'gone'");

    expect((await operator.run("resume", "hello")).stderr).toContain("was already ending");
    expect((await operator.run("stop", "hello")).status).toBe(0);
  });

  it("leaves the team as it is when claude cannot run", async () => {
    await using operator = new Operator();
    await start(operator);
    await operator.killSupervisor("hello");
    operator.writeConfig('claudeCommand = "/nowhere/claude"');

    const { status, stderr } = await operator.run("resume", "hello");

    expect(status).toBe(1);
    expect(stderr).toContain("The supervisor did not start.");
    expect((await operator.status("hello")).team).toMatchObject({
      supervisor: "missing",
      endedAt: null,
    });
  });

  it("is refused for a team that is running, has ended, has its report, or never started", async () => {
    const report = { summary: "It prints hello.", items: [{ spec: "1", status: "done" }] };
    await using operator = new Operator({
      ignoreSigterm: true,
      turns: [[], [{ do: "board", tool: "finish", input: { report } }, { do: "hold" }]],
    });
    await operator.run("new", "later", "--spec", operator.writeSpec("1. Hello."));
    await start(operator);
    const resume = async (team: string) => (await operator.run("resume", team)).stderr;

    expect(await resume("later")).toContain("has not been started");
    expect(await resume("hello")).toContain("already running");
    await operator.run("say", "hello", "finish");
    await waitFor("the answer to finish", async () =>
      operator.records().find(({ kind }) => kind === "board"),
    );
    await operator.killSupervisor("hello");
    expect(await resume("hello")).toContain("already has its report");
    await operator.run("stop", "hello");
    expect(await resume("hello")).toContain("has already ended (stopped)");
    expect(operator.startsOf("lead")).toHaveLength(1);
    expect(readFileSync(join(operator.teamsDir, "hello/report.json"), "utf8")).toContain("prints");
  });
});
