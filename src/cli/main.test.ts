import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { versionOutputSchema } from "../contract/index.ts";

const COMMANDS = ["new", "start", "list", "status", "chat", "say", "stop", "resume", "clean"];

const packageVersion = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"))).version;

function swarmpost(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "main.ts"), ...args],
    { encoding: "utf8" },
  );
  return { status, stdout, stderr };
}

describe("--version", () => {
  it("prints the package version", () => {
    expect(swarmpost("--version")).toEqual({
      status: 0,
      stdout: `${packageVersion}\n`,
      stderr: "",
    });
  });

  it("prints JSON that matches the contract with --json", () => {
    const { status, stdout } = swarmpost("--version", "--json");

    expect(status).toBe(0);
    expect(versionOutputSchema.parse(JSON.parse(stdout))).toEqual({
      protocol: 1,
      version: packageVersion,
    });
  });
});

describe("--help", () => {
  it("prints the usage and every command", () => {
    const { status, stdout } = swarmpost("--help");

    expect(status).toBe(0);
    expect(stdout).toContain("Usage: swarmpost");
    for (const command of COMMANDS) {
      expect(stdout).toMatch(new RegExp(`^  ${command} `, "m"));
    }
  });
});

describe("commands", () => {
  it.each(["chat", "say", "resume"])("fails %s as not implemented yet", (command) => {
    const { status, stdout, stderr } = swarmpost(command);

    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(`${command} is not implemented yet`);
  });

  it("fails a planned command the same way when it has options", () => {
    const { status, stderr } = swarmpost("chat", "hello", "--after", "3", "--json");

    expect(status).toBe(1);
    expect(stderr).toContain("chat is not implemented yet");
  });

  it.each([
    ["an unknown command", ["dance"], "Unknown command: dance"],
    ["an unknown option", ["--dance"], "--dance"],
    ["no command", [], "Usage: swarmpost"],
    ["--json alone", ["--json"], "Usage: swarmpost"],
  ])("fails with a usage error for %s", (_, args, message) => {
    const { status, stdout, stderr } = swarmpost(...args);

    expect(status).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain(message);
  });
});
