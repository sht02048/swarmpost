import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Operator, waitFor } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";

const SOUL = createSoul("You are tester-1. You test pages in a browser.");

async function openLead(operator: Operator) {
  await operator.run("start", "hello", "--spec", operator.writeSpec("1. Hello."));
  await operator.waitForState("hello", "idle");
  return operator.openBoardAs("hello", "lead");
}

function installBrowser(operator: Operator) {
  const pidFile = join(operator.root, "browser.pid");
  const release = join(operator.root, "browser.release");
  operator.installCommand(
    "fake-browser",
    [
      'if [ "$1" = hang ]; then',
      `  echo $$ > '${pidFile}'`,
      `  while [ ! -e '${release}' ]; do sleep 0.05; done`,
      "fi",
      'if [ "$1" = fail ]; then echo "no such page" >&2; exit 4; fi',
      'echo "$# $2 in $PWD, key: $ANTHROPIC_API_KEY"',
    ].join("\n"),
  );
  operator.writeConfig('browserCommand = "fake-browser"');
  return {
    release: () => operator.installCommand("../browser.release", ""),
    waitUntilRunning: () => waitFor("the browser", async () => existsSync(pidFile) || undefined),
  };
}

async function spawnTesters(operator: Operator) {
  const lead = await openLead(operator);
  for (const name of ["tester-1", "tester-2"]) {
    await lead.call("spawn", { name, soul: SOUL, tools: ["browser"] });
  }
  await lead.call("spawn", { name: "plain", soul: SOUL });
  return lead;
}

describe.concurrent("browser", () => {
  it("runs the operator's command outside the sandbox and gives back its output", async () => {
    await using operator = new Operator();
    installBrowser(operator);
    await using _ = await spawnTesters(operator);
    await using tester = await operator.openBoardAs("hello", "tester-1");
    await using plain = await operator.openBoardAs("hello", "plain");

    const opened = await tester.call("browser", { args: ["open", "a page; echo no"] });
    const failed = await tester.call("browser", { args: ["fail"] });

    const work = join(operator.teamsDir, "hello/agents/tester-1/work");
    expect(opened.output).toEqual({
      exitCode: 0,
      stdout: `2 a page; echo no in ${work}, key: \n`,
      stderr: "",
    });
    expect(failed.output).toEqual({ exitCode: 4, stdout: "", stderr: "no such page\n" });
    expect(await plain.toolNames()).not.toContain("browser");
  });

  it("is busy for the others while one agent uses it", async () => {
    await using operator = new Operator();
    const browser = installBrowser(operator);
    await using _ = await spawnTesters(operator);
    await using one = await operator.openBoardAs("hello", "tester-1");
    await using two = await operator.openBoardAs("hello", "tester-2");

    const first = one.call("browser", { args: ["hang", "page"] });
    await browser.waitUntilRunning();
    const refused = await two.call("browser", { args: ["open"] });
    browser.release();

    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain("busy, used by tester-1");
    expect((await first).isError).toBe(false);
    expect((await two.call("browser", { args: ["open"] })).isError).toBe(false);
  });

  it("is free again when the agent that uses it leaves", async () => {
    await using operator = new Operator();
    const browser = installBrowser(operator);
    await using lead = await spawnTesters(operator);
    await using one = await operator.openBoardAs("hello", "tester-1");
    await using two = await operator.openBoardAs("hello", "tester-2");
    void one.call("browser", { args: ["hang"] }).catch(() => undefined);
    await browser.waitUntilRunning();

    await lead.call("retire", { name: "tester-1", reason: "too slow" });

    const answer = await waitFor("the free browser", async () => {
      const { isError, text } = await two.call("browser", { args: ["open"] });
      return isError ? undefined : text;
    });
    expect(answer).toContain("agents/tester-2/work");
  });

  it("is refused at spawn when the operator has set no command", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);

    const refused = await lead.call("spawn", { name: "tester-1", soul: SOUL, tools: ["browser"] });

    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain("has set no browserCommand");
    expect((await operator.status("hello")).team.totalAgents).toBe(1);
  });
});
