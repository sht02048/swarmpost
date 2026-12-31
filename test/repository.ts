import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { CommandResult, Operator } from "./operator.ts";
import { waitFor } from "./operator.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Agent",
  GIT_AUTHOR_EMAIL: "agent@example.com",
  GIT_COMMITTER_NAME: "Agent",
  GIT_COMMITTER_EMAIL: "agent@example.com",
};

export class GitFolder {
  readonly path: string;
  readonly #home: string;

  constructor(path: string, home: string) {
    this.path = path;
    this.#home = home;
  }

  run(...args: string[]): Promise<CommandResult> {
    return new Promise((resolve) => {
      const child = execFile(
        "git",
        args,
        { cwd: this.path, env: { HOME: this.#home, PATH: "/usr/bin:/bin", ...IDENTITY } },
        (_, stdout, stderr) => resolve({ status: child.exitCode ?? -1, stdout, stderr }),
      );
    });
  }

  async read(...args: string[]): Promise<string> {
    const { status, stdout, stderr } = await this.run(...args);
    if (status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
    }
    return stdout.trimEnd();
  }

  async commit(files: { [path: string]: string }, message = "Change files"): Promise<string> {
    for (const [path, text] of Object.entries(files)) {
      const target = join(this.path, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    await this.read("add", "--all");
    await this.read("commit", "--quiet", "--message", message);
    return this.read("rev-parse", "HEAD");
  }

  async branches(): Promise<string[]> {
    const output = await this.read("for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/");
    return output.split("\n");
  }

  waitForCommit(branch: string, commit: string): Promise<true> {
    return waitFor(`${branch} at ${commit} in ${this.path}`, async () => {
      const { stdout } = await this.run("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
      return stdout.trimEnd() === commit ? true : undefined;
    });
  }
}

export async function createOriginal(
  operator: Operator,
  files: { [path: string]: string } = { "README.md": "# Hello\n" },
): Promise<GitFolder> {
  const draft = new GitFolder(join(operator.root, "draft"), operator.home);
  const original = new GitFolder(join(operator.root, "original.git"), operator.home);
  mkdirSync(draft.path);
  mkdirSync(original.path);
  await original.read("init", "--quiet", "--bare", "--initial-branch=main");
  await draft.read("init", "--quiet", "--initial-branch=main");
  await draft.commit(files, "Start");
  await draft.read("push", "--quiet", original.path, "main", "main:release");
  return original;
}

export const cloneOf = (operator: Operator, agent: string, team = "hello"): GitFolder =>
  new GitFolder(join(operator.teamsDir, team, "agents", agent, "work"), operator.home);

export const hubOf = (operator: Operator, team = "hello"): GitFolder =>
  new GitFolder(join(operator.teamsDir, team, "hub.git"), operator.home);

export async function startOn(operator: Operator, original: GitFolder): Promise<void> {
  const spec = operator.writeSpec("1. Print hello.");
  const repository = ["--repo", original.path, "--base", "main"];
  await operator.run("start", "hello", "--spec", spec, ...repository);
  await operator.waitForState("hello", "idle");
}
