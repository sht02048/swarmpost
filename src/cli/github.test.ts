import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";
import { cloneOf, createOriginal, startOn } from "../../test/repository.ts";
import { createSoul } from "../../test/souls.ts";

const SOUL = createSoul("You publish.");
const LINK = "https://github.example.com/acme/app/pull/7";
const PULL_REQUEST = { branch: "swarm/hello", title: 'Print "hello"', body: "It prints.\n\n$HOME" };

function installGitHub(operator: Operator, script = `echo "Creating"; echo ${LINK}`) {
  const calls = join(operator.root, "gh.log");
  const record = `for arg in "$@"; do printf '%s\\0' "$arg" >> '${calls}'; done`;
  operator.installCommand("fake-gh", `${record}\n${script}`);
  operator.writeConfig('githubCommand = "fake-gh"\nmirrorSeconds = 3600');
  return () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\0").slice(0, -1) : []);
}

async function startWithPublisher(operator: Operator) {
  const original = await createOriginal(operator);
  await startOn(operator, original);
  const lead = await operator.openBoardAs("hello", "lead");
  await lead.call("spawn", { name: "publisher", soul: SOUL, tools: ["github"] });
  const clone = cloneOf(operator, "publisher");
  const commit = await clone.commit({ "hello.txt": "hello\n" });
  await clone.read("push", "origin", "swarm/hello");
  return { original, lead, commit, publisher: await operator.openBoardAs("hello", "publisher") };
}

describe.concurrent("the github tool", () => {
  it("opens a pull request, which the status and the report list", async () => {
    await using operator = new Operator();
    const readCalls = installGitHub(operator);
    const { original, lead, publisher, commit } = await startWithPublisher(operator);

    const answer = await publisher.call("open_pr", PULL_REQUEST);

    expect(answer.output).toEqual({ url: LINK });
    const target = ["--repo", original.path, "--base", "main", "--head", "swarm/hello"];
    const text = ["--title", PULL_REQUEST.title, "--body", PULL_REQUEST.body];
    expect(readCalls()).toEqual(["pr", "create", ...target, ...text]);
    expect(await original.read("rev-parse", "swarm/hello")).toBe(commit);
    const { team, agents } = await operator.status("hello");
    expect(team.openPrs).toEqual([LINK]);
    expect(agents[1]?.tools).toEqual(["board", "github"]);

    const items = [{ spec: "1", status: "done" }];
    await lead.call("finish", { report: { summary: "Done.", items, prs: [LINK] } });
    const ended = await operator.waitForState("hello", "finished");
    expect(ended.team.report?.prs).toEqual([LINK]);
    expect(operator.readReportText("hello")).toContain(`- ${LINK}`);
  });

  it("puts the pull requests in a report that lead did not write", async () => {
    await using operator = new Operator();
    installGitHub(operator);
    const { publisher } = await startWithPublisher(operator);
    await publisher.call("open_pr", PULL_REQUEST);

    await operator.run("stop", "hello", "--now");

    expect((await operator.status("hello")).team.report?.prs).toEqual([LINK]);
  });

  it("pushes a branch, but not the base branch or one that is not in the hub", async () => {
    await using operator = new Operator();
    const readCalls = installGitHub(operator);
    const { original, publisher, commit } = await startWithPublisher(operator);

    expect((await publisher.call("push", { branch: "swarm/hello" })).output).toEqual({
      branch: "swarm/hello",
      commit,
    });
    expect(await original.read("rev-parse", "swarm/hello")).toBe(commit);
    for (const branch of ["main", "nowhere", "swarm/hello:refs/heads/main", "--all"]) {
      const answer = await publisher.call("push", { branch });
      expect(answer).toMatchObject({ isError: true });
      expect(answer.text).toContain("The team has no branch named");
    }
    expect(await original.read("rev-parse", "main")).not.toBe(commit);
    expect(readCalls()).toEqual([]);
  });

  it("tells the agent why GitHub refused, and what looks like a secret", async () => {
    await using operator = new Operator();
    const readCalls = installGitHub(operator, 'echo "a pull request already exists" >&2; exit 1');
    const { publisher } = await startWithPublisher(operator);

    const secret = await publisher.call("open_pr", {
      ...PULL_REQUEST,
      body: `ghp_${"a1".repeat(18)}`,
    });
    expect(secret.text).toContain("looks like a GitHub token");
    expect(readCalls()).toEqual([]);
    const refused = await publisher.call("open_pr", PULL_REQUEST);

    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain("a pull request already exists");
    expect((await operator.status("hello")).team.openPrs).toEqual([]);
  });

  it("is missing for an agent that did not get it, lead included", async () => {
    await using operator = new Operator();
    installGitHub(operator);
    const { lead } = await startWithPublisher(operator);
    await lead.call("spawn", { name: "builder", soul: SOUL });
    await using builder = await operator.openBoardAs("hello", "builder");

    for (const agent of [lead, builder]) {
      await expect(agent.call("push", { branch: "swarm/hello" })).rejects.toThrow("not found");
      await expect(agent.call("open_pr", PULL_REQUEST)).rejects.toThrow("not found");
    }
  });

  it("is refused in a team without a repository, which has none of this in its status", async () => {
    await using operator = new Operator();
    await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));
    await operator.waitForState("hello", "idle");
    await using lead = await operator.openBoardAs("hello", "lead");

    const answer = await lead.call("spawn", { name: "one", soul: SOUL, tools: ["github"] });

    expect(answer).toMatchObject({ isError: true });
    expect(answer.text).toContain("has no repository");
    const { team } = await operator.status("hello");
    expect(team.totalAgents).toBe(1);
    expect(team).not.toHaveProperty("repo");
    expect(team).not.toHaveProperty("openPrs");
  });
});
