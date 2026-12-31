import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";
import { agentSettingsSchema } from "../contract/index.ts";

async function startAndReadSettings(operator: Operator) {
  await operator.run("start", "hello", "--spec", operator.writeSpec("1. Print hello."));
  await operator.waitForState("hello", "idle");
  const args = operator.starts()[0]?.args ?? [];
  const path = args[args.indexOf("--settings") + 1] ?? "";
  return agentSettingsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

describe.concurrent("the settings of the lead", () => {
  it("block reading secrets both for the file tools and for the sandbox", async () => {
    await using operator = new Operator();

    const { permissions, sandbox } = await startAndReadSettings(operator);

    for (const directory of [
      join(operator.home, ".ssh"),
      join(operator.home, ".claude"),
      join(operator.configDir, "secrets"),
      join(operator.teamsDir, "hello/state"),
    ]) {
      expect(permissions.deny).toContain(`Read(/${directory}/**)`);
      expect(sandbox.filesystem.denyRead).toContain(directory);
    }
    expect(permissions.deny).toContain(`Read(/${operator.home}/**/.env)`);
    expect(sandbox.filesystem.denyRead).toContain(join(operator.home, "**/.env"));
    expect(sandbox.credentials.envVars).toContainEqual({
      name: "CLAUDE_CODE_OAUTH_TOKEN",
      mode: "deny",
    });
  });

  it("allow writing only to the lead's folders, the attachments, and the plan", async () => {
    await using operator = new Operator();

    const { permissions, sandbox } = await startAndReadSettings(operator);

    const team = join(operator.teamsDir, "hello");
    expect(sandbox.filesystem.allowWrite).toEqual([
      join(team, "agents/lead/work"),
      join(team, "agents/lead/tmp"),
      join(team, "shared/attachments"),
      join(team, "shared/PLAN.md"),
    ]);
    expect(permissions.allow.filter((rule) => rule.startsWith("Edit"))).toEqual([
      `Edit(/${team}/agents/lead/work/**)`,
      `Edit(/${team}/agents/lead/tmp/**)`,
      `Edit(/${team}/shared/attachments/**)`,
      `Edit(/${team}/shared/PLAN.md)`,
    ]);
  });

  it("deny force pushes, gh, and the tools that reach other sessions or a human", async () => {
    await using operator = new Operator();

    const { permissions } = await startAndReadSettings(operator);

    expect(permissions.deny).toEqual(
      expect.arrayContaining([
        "Bash(git push --force*)",
        "Bash(gh *)",
        "SendMessage",
        "ListAgents",
        "AskUserQuestion",
      ]),
    );
  });

  it("open npm, PyPI, and GitHub by default, and no local address", async () => {
    await using operator = new Operator();

    const { allowedDomains } = (await startAndReadSettings(operator)).sandbox.network;

    expect(allowedDomains).toEqual(
      expect.arrayContaining(["registry.npmjs.org", "pypi.org", "github.com"]),
    );
    expect(allowedDomains.filter((domain) => /localhost|127\.|::1/.test(domain))).toEqual([]);
  });

  it("take the allowed domains from the config file", async () => {
    await using operator = new Operator();
    operator.writeConfig('allowedDomains = ["*.example.com"]');

    const { sandbox } = await startAndReadSettings(operator);

    expect(sandbox.network.allowedDomains).toEqual(["*.example.com"]);
  });
});
