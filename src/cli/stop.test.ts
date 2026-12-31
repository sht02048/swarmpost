import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";

import { isAlive, Operator, waitFor } from "../../test/operator.ts";
import { cleanOutputSchema, teamOutputSchema } from "../contract/index.ts";

const LONG_TURN = [{ do: "wait" as const, ms: 60_000 }];

async function startTeam(operator: Operator): Promise<number> {
  await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));
  await operator.waitForStatus("hello", "started", ({ agents }) => agents.length === 1);
  return waitFor("the lead process", async () => operator.starts()[0]?.pid);
}

async function killSupervisor(operator: Operator): Promise<void> {
  const [call = ""] = await waitFor("caffeinate", async () => {
    const calls = operator.caffeinateCalls();
    return calls.length === 0 ? undefined : calls;
  });
  process.kill(Number(call.slice(3)), "SIGKILL");
  await operator.waitForStatus(
    "hello",
    "without a supervisor",
    ({ team }) => team.supervisor === "missing",
  );
}

describe.concurrent("stop --now", () => {
  it("ends a working lead and the supervisor, and the team is stopped", async () => {
    await using operator = new Operator({ turns: [LONG_TURN] });
    const lead = await startTeam(operator);

    const { status, stdout } = await operator.run("stop", "hello", "--now", "--json");

    expect(status).toBe(0);
    expect(teamOutputSchema.parse(JSON.parse(stdout)).team).toEqual({
      name: "hello",
      state: "stopped",
    });
    expect(isAlive(lead)).toBe(false);
    const { team, agents } = await operator.status("hello");
    expect(team).toMatchObject({ state: "stopped", supervisor: "none", runningAgents: 0 });
    expect(team.endedAt).not.toBeNull();
    expect(agents).toMatchObject([{ name: "lead", state: "gone" }]);
  });

  it("kills a lead that ignores the request to end", async () => {
    await using operator = new Operator({ ignoreSigterm: true, turns: [LONG_TURN] });
    const lead = await startTeam(operator);

    await operator.run("stop", "hello", "--now");

    expect(operator.records()).toContainEqual({ kind: "sigterm" });
    expect(isAlive(lead)).toBe(false);
    expect((await operator.status("hello")).team.state).toBe("stopped");
  });

  it("ends the tool processes of a lead that ignores the request to end", async () => {
    await using operator = new Operator({
      ignoreSigterm: true,
      turns: [[{ do: "spawn" }, ...LONG_TURN]],
    });
    await startTeam(operator);
    const tool = await waitFor("the tool process", async () => operator.toolProcesses()[0]);

    await operator.run("stop", "hello", "--now");

    expect(isAlive(tool)).toBe(false);
  });

  it.each([
    ["the time zone changes", '[ -n "$TZ" ] || export TZ=Asia/Seoul; exec /bin/ps "$@"'],
    ["ps stops working", "exit 1"],
  ])("ends the lead after %s", async (_, script) => {
    await using operator = new Operator({ ignoreSigterm: true, turns: [LONG_TURN] });
    const lead = await startTeam(operator);
    await delay(500);
    operator.installCommand("ps", script);

    const { status } = await operator.run("stop", "hello", "--now");

    expect(status).toBe(0);
    expect(isAlive(lead)).toBe(false);
    expect((await operator.status("hello")).team.state).toBe("stopped");
  });

  it("refuses a team that was not started or has ended", async () => {
    await using operator = new Operator();
    await operator.run("new", "hello", "--spec", operator.writeSpec("1. Print hello."));

    expect(await operator.run("stop", "hello", "--now")).toMatchObject({
      status: 1,
      stderr: "Team hello has not been started.\n",
    });

    await operator.run("start", "hello");
    await operator.run("stop", "hello", "--now");
    expect(await operator.run("stop", "hello", "--now")).toMatchObject({
      status: 1,
      stderr: "Team hello has already ended (stopped).\n",
    });
  });

  it("leaves a report too", async () => {
    await using operator = new Operator({ turns: [LONG_TURN] });
    await startTeam(operator);

    await operator.run("stop", "hello", "--now");

    expect((await operator.status("hello")).team.report?.summary).toContain("stopped by operator");
  });
});

describe.concurrent("a team whose supervisor was killed", () => {
  it("shows the supervisor as missing", async () => {
    await using operator = new Operator();
    await startTeam(operator);

    await killSupervisor(operator);

    expect((await operator.status("hello")).team).toMatchObject({
      supervisor: "missing",
      endedAt: null,
    });
  });

  it("keeps the report that lead gave before", async () => {
    const report = { summary: "It prints hello.", items: [{ spec: "1", status: "done" }] };
    await using operator = new Operator({
      ignoreSigterm: true,
      turns: [[{ do: "board", tool: "finish", input: { report } }, ...LONG_TURN]],
    });
    await startTeam(operator);
    await waitFor("the answer to finish", async () =>
      operator.records().find(({ kind }) => kind === "board"),
    );
    await killSupervisor(operator);

    await operator.run("stop", "hello");

    expect((await operator.status("hello")).team).toMatchObject({ state: "stopped", report });
  });

  it.each([[["--now"]], [[]]])(
    "cannot be started or cleaned, but is ended by stop %j",
    async (options) => {
      await using operator = new Operator({ ignoreSigterm: true, turns: [LONG_TURN] });
      const lead = await startTeam(operator);
      await killSupervisor(operator);
      expect(isAlive(lead)).toBe(true);

      expect((await operator.run("start", "hello")).stderr).toContain("supervisor is missing");
      expect((await operator.run("clean", "hello")).status).toBe(1);
      expect((await operator.run("status", "hello", "--wait")).stderr).toContain("is missing");
      await operator.run("stop", "hello", ...options);

      expect(isAlive(lead)).toBe(false);
      const { team } = await operator.status("hello");
      expect(team).toMatchObject({ state: "stopped", supervisor: "none" });
      expect(team.report?.summary).toContain("stopped by operator");
    },
  );
});

describe.concurrent("a team whose lead cannot work", () => {
  it("fails when the lead ends on its own", async () => {
    await using operator = new Operator({ turns: [[{ do: "exit", code: 3 }]] });

    await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));

    const { team, agents } = await operator.waitForState("hello", "failed");
    expect(team).toMatchObject({
      failure: "lead ended on its own: exit code 3",
      supervisor: "none",
      runningAgents: 0,
    });
    expect(team.report?.summary).toContain("lead ended on its own: exit code 3");
    expect(agents).toMatchObject([{ name: "lead", state: "dead" }]);
  });

  it("ends the tool processes that a crashed lead left, even one that holds its output", async () => {
    await using operator = new Operator({
      turns: [
        [
          { do: "spawn", stdout: "inherit" },
          { do: "wait", ms: 5_000 },
          { do: "exit", code: 9 },
        ],
      ],
    });
    await startTeam(operator);

    const { team } = await operator.waitForState("hello", "failed");

    expect(team.failure).toBe("lead ended on its own: exit code 9");
    const [tool = 0] = operator.toolProcesses();
    expect(tool).toBeGreaterThan(0);
    expect(isAlive(tool)).toBe(false);
  });

  it("fails when the claude command does not exist", async () => {
    await using operator = new Operator();
    operator.writeConfig('claudeCommand = "/nowhere/claude"');

    await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));

    const { team } = await operator.waitForState("hello", "failed");
    expect(team.failure).toContain("/nowhere/claude --version");
  });
});

describe.concurrent("clean", () => {
  it("refuses a running team and deletes the folder of an ended one", async () => {
    await using operator = new Operator();
    await startTeam(operator);
    const folder = join(operator.teamsDir, "hello");

    const refused = await operator.run("clean", "hello");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("has not ended");
    expect(existsSync(folder)).toBe(true);

    await operator.run("stop", "hello", "--now");
    const { status, stdout } = await operator.run("clean", "hello", "--json");
    expect(status).toBe(0);
    expect(cleanOutputSchema.parse(JSON.parse(stdout)).cleaned).toBe("hello");
    expect(existsSync(folder)).toBe(false);
  });

  it.each(["nobody", "..", "../teams"])("refuses %s, which is not a team", async (name) => {
    await using operator = new Operator();
    await operator.run("new", "hello", "--spec", operator.writeSpec("1. Print hello."));

    expect(await operator.run("clean", name)).toMatchObject({
      status: 1,
      stderr: `There is no team named ${name}.\n`,
    });
    expect((await operator.list()).teams).toHaveLength(1);
  });
});
