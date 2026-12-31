import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";
import { cloneOf, createOriginal, hubOf, startOn } from "../../test/repository.ts";
import { createSoul } from "../../test/souls.ts";
import { agentSettingsSchema } from "../contract/index.ts";

const SOUL = createSoul("You build.");
const REPORT = { summary: "It prints hello.", items: [{ spec: "1", status: "done" }] };

describe.concurrent("a team with a repository", () => {
  it("gets a hub with a team branch, and every agent gets a clone of it on that branch", async () => {
    await using operator = new Operator();
    const original = await createOriginal(operator);
    const base = await original.read("rev-parse", "main");

    await startOn(operator, original);
    await using lead = await operator.openBoardAs("hello", "lead");
    await lead.call("spawn", { name: "builder", soul: SOUL });

    const hub = hubOf(operator);
    expect(await hub.branches()).toEqual(["main", "swarm/hello"]);
    expect(await hub.read("rev-parse", "swarm/hello")).toBe(base);
    expect(await hub.read("config", "remote.github.url")).toBe(original.path);
    for (const agent of ["lead", "builder"]) {
      const clone = cloneOf(operator, agent);
      expect(await clone.read("branch", "--show-current")).toBe("swarm/hello");
      expect(await clone.read("rev-parse", "HEAD", "origin/main")).toBe(`${base}\n${base}`);
      expect(await clone.read("rev-parse", "--absolute-git-dir")).toBe(join(clone.path, ".git"));
      expect(await clone.read("remote", "get-url", "--push", "origin")).toContain("hub.git");
    }
    expect((await operator.status("hello")).team).toMatchObject({
      repo: original.path,
      baseBranch: "main",
      teamBranch: "swarm/hello",
      openPrs: [],
    });
    expect((await operator.run("status", "hello")).stdout).toContain("swarm/hello, from main");
  });

  it("tells its agents how to work on it, and lets them reach the hub only by its socket", async () => {
    await using operator = new Operator();
    await startOn(operator, await createOriginal(operator));

    const args = operator.starts()[0]?.args ?? [];
    const readArgument = (name: string) => readFileSync(args[args.indexOf(name) + 1] ?? "", "utf8");
    const prompt = readArgument("--append-system-prompt-file");
    for (const text of [
      "Commit small and often",
      "git pull --rebase origin swarm/hello",
      "Never force push",
      "Commit only what the spec asks for",
    ]) {
      expect(prompt).toContain(text);
    }
    expect(prompt).not.toContain("{{");
    const { network, filesystem } = agentSettingsSchema.parse(
      JSON.parse(readArgument("--settings")),
    ).sandbox;
    const hub = hubOf(operator).path;
    expect(filesystem.denyRead).toContain(hub);
    expect(filesystem.allowWrite.filter((path) => hub.startsWith(path))).toEqual([]);
    expect(network.allowUnixSockets).toHaveLength(1);
    expect(existsSync(network.allowUnixSockets?.[0] ?? "")).toBe(true);
  });

  it("shares commits through the hub and copies them to the original repository", async () => {
    await using operator = new Operator();
    operator.writeConfig("mirrorSeconds = 0.2");
    const original = await createOriginal(operator);
    await startOn(operator, original);
    await using lead = await operator.openBoardAs("hello", "lead");
    await lead.call("spawn", { name: "builder", soul: SOUL });
    const [one, two] = [cloneOf(operator, "lead"), cloneOf(operator, "builder")];

    await one.commit({ "one.txt": "one\n" });
    await one.read("push", "origin", "swarm/hello");
    await two.commit({ "two.txt": "two\n" });
    expect((await two.run("push", "origin", "swarm/hello")).status).not.toBe(0);
    await two.read("pull", "--quiet", "--rebase", "origin", "swarm/hello");
    await two.read("push", "origin", "swarm/hello");
    await two.read("switch", "--quiet", "--create", "feature");
    const feature = await two.commit({ "feature.txt": "feature\n" });
    await two.read("push", "origin", "feature");

    await original.waitForCommit("swarm/hello", await two.read("rev-parse", "swarm/hello"));
    await original.waitForCommit("feature", feature);
    expect(await original.branches()).toEqual(["feature", "main", "release", "swarm/hello"]);
  });

  it("logs a copy that fails and copies again after the next change", async () => {
    await using operator = new Operator();
    operator.writeConfig("mirrorSeconds = 0.2");
    const original = await createOriginal(operator);
    await startOn(operator, original);
    const clone = cloneOf(operator, "lead");
    await original.read("config", "receive.maxInputSize", "1");
    await clone.commit({ "one.txt": "one\n" });
    await clone.read("push", "origin", "swarm/hello");
    await operator.waitForStatus("hello", "unable to copy", () =>
      operator.readLog("hello", "supervisor.log").includes("Could not copy swarm/hello to GitHub"),
    );

    await original.read("config", "--unset", "receive.maxInputSize");
    const commit = await clone.commit({ "two.txt": "two\n" });
    await clone.read("push", "origin", "swarm/hello");

    expect(await original.waitForCommit("swarm/hello", commit)).toBe(true);
  });
});

describe.concurrent("the end of a team with a repository", () => {
  it.each(["finish", "stop"])(
    "by %s copies the last commits, deletes the clones, and keeps the hub until clean",
    async (way) => {
      await using operator = new Operator();
      operator.writeConfig("mirrorSeconds = 3600\nstopGraceSeconds = 0.2");
      const original = await createOriginal(operator);
      await startOn(operator, original);
      const clone = cloneOf(operator, "lead");
      const commit = await clone.commit({ "hello.txt": "hello\n" });
      await clone.read("push", "origin", "swarm/hello");

      if (way === "finish") {
        await using lead = await operator.openBoardAs("hello", "lead");
        await lead.call("finish", { report: REPORT });
      } else {
        await operator.run("stop", "hello");
      }
      await operator.waitForState("hello", way === "finish" ? "finished" : "stopped");

      expect(existsSync(clone.path)).toBe(false);
      expect(await hubOf(operator).read("rev-parse", "swarm/hello")).toBe(commit);
      expect(await original.read("rev-parse", "swarm/hello")).toBe(commit);
      expect((await operator.run("status", "hello", "--wait")).status).toBe(0);
      expect((await operator.run("clean", "hello")).status).toBe(0);
      expect(existsSync(join(operator.teamsDir, "hello"))).toBe(false);
    },
  );

  it("by --hours deletes the clones and keeps the hub", async () => {
    await using operator = new Operator();
    operator.writeConfig("stopGraceSeconds = 0.2");
    const original = await createOriginal(operator);
    const team = ["hello", "--spec", operator.writeSpec("1. Print hello."), "--hours", "0.001"];

    await operator.run("start", ...team, "--repo", original.path, "--base", "main");
    await operator.waitForState("hello", "stopped");

    expect(operator.starts()[0]?.cwd).toBe(cloneOf(operator, "lead").path);
    expect(existsSync(cloneOf(operator, "lead").path)).toBe(false);
    expect(await hubOf(operator).branches()).toContain("swarm/hello");
  });

  it("keeps the clones of a team that failed", async () => {
    const dying = [{ do: "exit" as const, code: 3 }];
    await using operator = new Operator({ turns: [[], dying], resumed: [dying] });
    await startOn(operator, await createOriginal(operator));

    await operator.run("say", "hello", "Go on.");
    await operator.waitForState("hello", "failed");

    expect(existsSync(join(cloneOf(operator, "lead").path, "README.md"))).toBe(true);
  });
});

describe.concurrent("--repo and --base", () => {
  it.each([
    ["--repo alone", ["--repo", "."], "together"],
    ["--base alone", ["--base", "main"], "together"],
    ["a folder that does not exist", ["--repo", "./nowhere", "--base", "main"], "neither a folder"],
    [
      "a token in the address",
      ["--repo", "https://made-up@example.com/acme/app.git", "--base", "main"],
      "must not contain a login",
    ],
  ])("refuse %s", async (_, options, message) => {
    await using operator = new Operator();
    const spec = operator.writeSpec("1. Print hello.");

    const { status, stderr } = await operator.run("new", "hello", "--spec", spec, ...options);

    expect(status).toBe(2);
    expect(stderr).toContain(message);
    expect(stderr).not.toContain("made-up");
  });

  it("refuse a missing base and a taken team branch, and leave no team behind", async () => {
    await using operator = new Operator();
    const original = await createOriginal(operator);
    await original.read("branch", "swarm/taken", "main");
    const spec = operator.writeSpec("1. Print hello.");
    const create = (team: string, base: string) =>
      operator.run("new", team, "--spec", spec, "--repo", original.path, "--base", base);

    const missing = await create("hello", "nowhere");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain(`${original.path} has no branch named nowhere.\n`);
    expect((await create("taken", "main")).stderr).toContain("already has a branch named");
    expect(readdirSync(operator.teamsDir)).toEqual([]);
    expect((await create("hello", "main")).status).toBe(0);
    expect((await create("hello", "main")).stderr).toContain("Team hello already exists.\n");
  });
});
