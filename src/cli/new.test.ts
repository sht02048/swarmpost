import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";
import { teamOutputSchema } from "../contract/index.ts";

describe.concurrent("new", () => {
  it("creates a team that waits for start", async () => {
    await using operator = new Operator();
    const spec = operator.writeSpec("1. Print hello.");

    const { status, stdout } = await operator.run("new", "hello", "--spec", spec, "--json");

    expect(status).toBe(0);
    expect(teamOutputSchema.parse(JSON.parse(stdout)).team).toEqual({
      name: "hello",
      state: "starting",
    });
    expect((await operator.status("hello")).team).toMatchObject({
      state: "starting",
      supervisor: "none",
      startedAt: null,
      limits: { maxAgents: 8, maxTotal: 16, hours: null, idleMinutes: 30 },
    });
    expect(operator.starts()).toEqual([]);

    await operator.run("start", "hello");
    expect((await operator.waitForState("hello", "idle")).team.startedAt).not.toBeNull();
  });

  it("keeps the idle minutes of the team apart from those in the config file", async () => {
    await using operator = new Operator();
    operator.writeConfig("idleMinutes = 7");
    const spec = operator.writeSpec("1. Print hello.");

    await operator.run("new", "own", "--spec", spec, "--idle-minutes", "5");
    await operator.run("new", "default", "--spec", spec);
    operator.writeConfig("idleMinutes = 9");

    expect((await operator.status("own")).team.limits.idleMinutes).toBe(5);
    expect((await operator.status("default")).team.limits.idleMinutes).toBe(7);
  });

  it("refuses a name that is taken", async () => {
    await using operator = new Operator();
    const spec = operator.writeSpec("1. Print hello.");
    await operator.run("new", "hello", "--spec", spec, "--ref", "first");

    expect(await operator.run("new", "hello", "--spec", spec)).toMatchObject({
      status: 1,
      stderr: "Team hello already exists.\n",
    });
    expect((await operator.status("hello")).team.ref).toBe("first");
  });

  it.each(["Hello", "a_b", "a/b", "..", "héllo", "a".repeat(65)])(
    "refuses the name %s",
    async (name) => {
      await using operator = new Operator();

      const result = await operator.run("new", name, "--spec", operator.writeSpec("1. Hello."));

      expect(result.status).toBe(2);
      expect(result.stderr).toContain("not a valid team name");
      expect((await operator.list()).teams).toEqual([]);
    },
  );

  it.each([
    ["no spec", ["hello"], "--spec"],
    ["a missing spec", ["hello", "--spec", "nowhere.md"], "Could not read the spec"],
    ["no name", ["--spec", "spec.md"], "name of one team"],
    ["a fraction of an agent", ["hello", "--spec", "spec.md", "--max-agents", "1.5"], "whole"],
    ["no time", ["hello", "--spec", "spec.md", "--hours", "0"], "positive"],
    ["no idle time", ["hello", "--spec", "spec.md", "--idle-minutes", "0"], "positive"],
    ["a negative idle time", ["hello", "--spec", "spec.md", "--idle-minutes=-1"], "positive"],
    [
      "a negative idle time after a space",
      ["hello", "--spec", "spec.md", "--idle-minutes", "-1"],
      "ambiguous",
    ],
    ["an idle time in words", ["hello", "--spec", "spec.md", "--idle-minutes", "abc"], "positive"],
    [
      "more agents at once than in total",
      ["hello", "--spec", "spec.md", "--max-agents", "3", "--max-total", "2"],
      "--max-total",
    ],
  ])("refuses %s", async (_, args, message) => {
    await using operator = new Operator();
    operator.writeSpec("1. Hello.");

    const { status, stderr } = await operator.run("new", ...args);

    expect(status).toBe(2);
    expect(stderr).toContain(message);
  });
});

describe.concurrent("start", () => {
  it("refuses a team that is running, has ended, or does not exist", async () => {
    await using operator = new Operator();
    await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));

    expect((await operator.run("start", "hello")).stderr).toContain("already running");
    await operator.run("stop", "hello", "--now");
    expect((await operator.run("start", "hello")).stderr).toContain("already ended");
    expect((await operator.run("start", "nobody")).stderr).toContain("no team named nobody");
  });

  it("refuses an option that only a new team can take", async () => {
    await using operator = new Operator();

    for (const [option, value] of [
      ["--ref", "ACME-1"],
      ["--idle-minutes", "5"],
    ] as const) {
      const { status, stderr } = await operator.run("start", "hello", option, value);

      expect(status).toBe(2);
      expect(stderr).toContain(`${option} needs --spec`);
    }
  });
});

describe.concurrent("list", () => {
  it("lists every team with its reference, state, and start time", async () => {
    await using operator = new Operator();
    expect((await operator.list()).teams).toEqual([]);
    const spec = operator.writeSpec("1. Print hello.");

    await operator.run("start", "running", "--spec", spec, "--ref", "ACME-1");
    await operator.run("new", "waiting", "--spec", spec);
    const { team } = await operator.waitForState("running", "idle");

    expect((await operator.list()).teams).toEqual([
      { name: "running", ref: "ACME-1", state: "idle", startedAt: team.startedAt },
      { name: "waiting", ref: null, state: "starting", startedAt: null },
    ]);
  });
});

describe.concurrent("a team whose supervisor died before it created the database", () => {
  it("counts as not started and does not hide the other teams", async () => {
    await using operator = new Operator();
    const spec = operator.writeSpec("1. Print hello.");
    await operator.run("new", "broken", "--spec", spec);
    await operator.run("new", "other", "--spec", spec);
    writeFileSync(join(operator.teamsDir, "broken/state/team.db"), "");

    expect((await operator.list()).teams.map(({ name }) => name)).toEqual(["broken", "other"]);
    expect((await operator.status("broken")).team.supervisor).toBe("none");
    await operator.run("start", "broken");
    await operator.waitForState("broken", "idle");
  });
});

describe.concurrent("the config file", () => {
  it("sets the team folders, the claude command, and the default limits", async () => {
    await using operator = new Operator();
    operator.writeConfig(
      `teamsDir = "~/swarms"\nclaudeCommand = "${operator.claude}"\nmaxAgents = 3\nmaxTotal = 4\n`,
    );

    await operator.runWith(
      { PATH: "/usr/bin:/bin" },
      "start",
      "hello",
      "--spec",
      operator.writeSpec("1. Print hello."),
    );

    const { team } = await operator.waitForState("hello", "idle");
    expect(team.limits).toMatchObject({ maxAgents: 3, maxTotal: 4 });
    expect(existsSync(join(operator.home, "swarms/hello/team.json"))).toBe(true);
  });

  it.each([
    ["an unknown key", "maxAgent = 3", "maxAgent"],
    ["a relative claude command", 'claudeCommand = "./claude"', "claudeCommand"],
    ["localhost as an allowed domain", 'allowedDomains = ["localhost:3000"]', "allowedDomains"],
    ["text that is not TOML", "maxAgents = ", "not valid TOML"],
  ])("is refused with %s", async (_, toml, message) => {
    await using operator = new Operator();
    const spec = operator.writeSpec("1. Print hello.");
    operator.writeConfig(toml);

    const { status, stderr } = await operator.run("new", "hello", "--spec", spec);
    operator.writeConfig("");

    expect(status).toBe(1);
    expect(stderr).toContain("config.toml");
    expect(stderr).toContain(message);
  });
});
