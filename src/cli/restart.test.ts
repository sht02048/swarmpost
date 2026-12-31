import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Operator, waitFor } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";

const SOUL = createSoul("You are builder. You build the command line.");
const EXIT = { do: "exit" as const, code: 9 };
const RESTARTED =
  "You were restarted. Check `git status` in your work folder first. For any command whose outcome is unknown, verify it by the time and content of its results, and rerun it if needed.";

const valueOf = (args: string[] | undefined, name: string): string | undefined =>
  args?.includes(name) === true ? args[args.indexOf(name) + 1] : undefined;

async function openLead(operator: Operator) {
  await operator.run("start", "hello", "--spec", operator.writeSpec("1. Hello."));
  await operator.waitForState("hello", "idle");
  return operator.openBoardAs("hello", "lead");
}

async function spawnBuilder(operator: Operator) {
  const lead = await openLead(operator);
  await lead.call("spawn", { name: "builder", soul: SOUL });
  return lead;
}

const inputsAfterRestart = (operator: Operator, count: number) =>
  waitFor("the inputs after the restart", async () => {
    const lines = operator.inputsOfRun("builder", 1);
    return lines.length >= count ? lines : undefined;
  });

describe.concurrent("an agent that dies", () => {
  it("goes on with its conversation and gets every post that it had not taken in", async () => {
    await using operator = new Operator({
      peers: { builder: { turns: [[], [{ do: "hold" }, EXIT]] } },
    });
    await using lead = await spawnBuilder(operator);
    await lead.call("send", { to: ["builder"], body: "die" });
    await operator.waitForStatus(
      "hello",
      "working",
      ({ agents }) => agents[1]?.state === "working",
    );
    await waitFor("the post", async () => operator.stdinLines("builder")[1]);
    for (const body of ["one", "two", "three"]) {
      await lead.call("send", { room: "#general", body });
    }
    await operator.waitForPosts("builder", 4);
    operator.release();

    const lines = await inputsAfterRestart(operator, 4);

    const [first, second] = operator.startsOf("builder");
    expect(valueOf(first?.args, "--session-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(valueOf(second?.args, "--resume")).toBe(valueOf(first?.args, "--session-id"));
    expect(second?.args).not.toContain("--session-id");
    for (const option of ["--settings", "--mcp-config", "--append-system-prompt-file"]) {
      expect(valueOf(second?.args, option)).toBe(valueOf(first?.args, option));
    }
    expect(second?.cwd).toBe(first?.cwd);
    expect(lines[0]).toContain(JSON.stringify(RESTARTED));
    expect(lines.slice(1).map((line) => /│ (\w+)/.exec(line)?.[1])).toEqual([
      "one",
      "two",
      "three",
    ]);
    expect(operator.readLog("hello", "builder.input.jsonl")).toBe(
      operator
        .stdinLines("builder")
        .map((line) => `${line}\n`)
        .join(""),
    );
    const { agents } = await operator.waitForState("hello", "idle");
    expect(agents[1]?.state).toBe("idle");
    await using builder = await operator.openBoardAs("hello", "builder");
    expect(await builder.call("send", { room: "#general", body: "back" })).toMatchObject({
      isError: false,
    });
  });

  it("starts over with its first input when it died before the conversation began", async () => {
    await using operator = new Operator();
    const marker = join(operator.root, "died");
    operator.installCommand(
      "dies-once",
      `if [ "$1" != --version ] && [ ! -e '${marker}' ]; then touch '${marker}'; exit 7; fi\nexec claude "$@"`,
    );
    operator.writeConfig('claudeCommand = "dies-once"');

    await using _ = await openLead(operator);

    expect(operator.starts()).toHaveLength(1);
    expect(operator.starts()[0]?.args).toContain("--session-id");
    expect(operator.stdinLines()[0]).toContain("This is the whole spec.");
  });

  it("keeps what it spent before, whether or not claude counts that again", async () => {
    const spend = (costUsd: number) => ({
      do: "spend" as const,
      costUsd,
      inputTokens: costUsd * 10,
      outputTokens: 1,
    });
    await using operator = new Operator({
      peers: {
        fresh: { turns: [[spend(4)], [EXIT]], resumed: [[spend(1)]] },
        restored: { turns: [[spend(4)], [EXIT]], resumed: [[spend(5)]] },
      },
    });
    await using lead = await openLead(operator);
    for (const name of ["fresh", "restored"]) {
      await lead.call("spawn", { name, soul: SOUL });
      await operator.waitForStatus("hello", "paid", ({ agents }) =>
        agents.some((agent) => agent.name === name && agent.costUsd === 4),
      );
      await lead.call("send", { to: [name], body: "die" });
    }

    const { agents } = await operator.waitForStatus("hello", "paid again", (status) =>
      status.agents.slice(1).every(({ costUsd }) => costUsd > 4),
    );

    expect(agents.slice(1).map(({ costUsd, tokens }) => [costUsd, tokens.input])).toEqual([
      [5, 50],
      [5, 50],
    ]);
  });
});

describe.concurrent("an agent that keeps dying", () => {
  it("stays dead after three restarts, and lead gets its last error and its tasks", async () => {
    const dying = [
      { do: "complain" as const, text: "Authorization: Basic made-up" },
      { do: "complain" as const, text: "MY_SECRET_ACCESS_KEY=made-up run --token made-up" },
      { do: "complain" as const, text: "fatal: no model, api_key=made-up-value, Bearer made-up" },
      EXIT,
    ];
    await using operator = new Operator({
      peers: { builder: { turns: [[], dying], resumed: [dying] } },
    });
    await using lead = await spawnBuilder(operator);
    operator.writePlan(
      "hello",
      [
        "| Item | Task | Owner | State |",
        "| --- | --- | --- | --- |",
        "| 1 | Print hello | builder | taken |",
        "| 2 | Print bye | builder | done |",
        "| 3 | Print more | builder-2 | open |",
      ].join("\n"),
    );
    await lead.call("send", { to: ["builder"], body: "die" });

    const posts = await operator.waitUntilGiven("lead", ({ content }) =>
      content.includes("stays dead"),
    );

    const notice = posts.at(-1)?.content ?? "";
    expect(notice).toMatch(/^\[board DM · supervisor → lead · \d+\]\n/);
    expect(notice).toContain("builder is dead and stays dead: it was restarted 3 times");
    expect(notice).toContain("Last error: exit code 9");
    expect(notice).toContain("fatal: no model, api_key=[secret]");
    expect(notice).not.toContain("made-up");
    expect(notice).toContain("- 1 · Print hello (taken)");
    expect(notice).not.toMatch(/Print bye|Print more/);
    expect(operator.startsOf("builder")).toHaveLength(4);
    const { team, agents } = await operator.status("hello");
    expect(agents[1]?.state).toBe("dead");
    expect(team).toMatchObject({ supervisor: "running", runningAgents: 1 });
  });

  it("is restarted again when its earlier deaths are long ago", async () => {
    await using operator = new Operator({
      peers: { builder: { turns: [[], [EXIT]], resumed: [[EXIT]] } },
    });
    operator.writeConfig("restartWindowMinutes = 0.0001");
    await using lead = await spawnBuilder(operator);

    await lead.call("send", { to: ["builder"], body: "die" });

    const sixth = await waitFor("six starts", async () => operator.startsOf("builder")[5]);
    expect(sixth.args).toContain("--resume");
  });
});

describe.concurrent("an agent that is working but gives no output", () => {
  const isInterrupt = (line: string) => line.includes('"subtype":"interrupt"');

  it("is interrupted, and goes on in the same process when it answers", async () => {
    await using operator = new Operator({
      peers: { builder: { turns: [[], [{ do: "hold" }]] } },
    });
    operator.writeConfig("silentMinutes = 0.02");
    await using lead = await spawnBuilder(operator);

    await lead.call("send", { to: ["builder"], body: "hang" });

    const posts = await waitFor("the notice", async () => {
      const lines = operator.stdinLines("builder");
      return lines.some((line) => line.includes("You were interrupted")) ? lines : undefined;
    });
    expect(posts.filter(isInterrupt)).toHaveLength(1);
    await operator.waitForState("hello", "idle");
    expect(operator.startsOf("builder")).toHaveLength(1);
    expect(operator.stdinLines("lead").filter(isInterrupt)).toEqual([]);
  });

  it("is ended and restarted when it does not answer", async () => {
    await using operator = new Operator({
      ignoreSigterm: true,
      peers: { builder: { turns: [[], [{ do: "freeze" }]] } },
    });
    operator.writeConfig("silentMinutes = 0.02\ninterruptSeconds = 0.5");
    await using lead = await spawnBuilder(operator);

    await lead.call("send", { to: ["builder"], body: "hang" });

    const [notice] = await inputsAfterRestart(operator, 1);
    expect(notice).toContain("You were restarted.");
    expect(
      operator.readLog("hello", "builder.input.jsonl").split("\n").filter(isInterrupt),
    ).toHaveLength(1);
    expect(operator.readLog("hello", "supervisor.log")).toContain("did not answer an interrupt");
  });
});
