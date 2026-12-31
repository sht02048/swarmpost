import { chmod, mkdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { z } from "zod";

import { OperatorError } from "../team/operator-error.ts";
import { CommandError, runGit } from "./command.ts";

export const REMOTE = "github";
export const ORIGINAL_BRANCHES = "refs/upstream/";
export const BRANCHES = "refs/heads/";

export const repositorySchema = z.object({
  address: z.string(),
  baseBranch: z.string(),
  teamBranch: z.string(),
});

export type Repository = z.infer<typeof repositorySchema>;

export const nameTeamBranch = (team: string): string => `swarm/${team}`;

export const quoteForShell = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

export const siblingScript = (name: string): string =>
  join(import.meta.dirname, `${name}${extname(import.meta.filename)}`);

export async function readBranches(hub: string, prefix: string): Promise<Map<string, string>> {
  const output = await runGit(["for-each-ref", "--format=%(objectname) %(refname)", prefix], {
    cwd: hub,
  });
  return new Map(
    output
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [commit = "", ref = ""] = line.split(" ");
        return [ref.slice(prefix.length), commit];
      }),
  );
}

async function fillHub(hub: string, repository: Repository): Promise<void> {
  const { address, baseBranch, teamBranch } = repository;
  const settings = {
    [`remote.${REMOTE}.url`]: address,
    "transfer.hideRefs": ORIGINAL_BRANCHES.slice(0, -1),
    "gc.auto": "0",
    "maintenance.auto": "false",
    "receive.autogc": "false",
  };
  for (const [name, value] of Object.entries(settings)) {
    await runGit(["config", name, value], { cwd: hub });
  }
  await runGit(["fetch", "--quiet", REMOTE, `+${BRANCHES}*:${ORIGINAL_BRANCHES}*`], { cwd: hub });
  const branches = await readBranches(hub, ORIGINAL_BRANCHES);
  const base = branches.get(baseBranch);
  if (base === undefined) {
    throw new OperatorError(`${address} has no branch named ${baseBranch}.`);
  }
  if (branches.has(teamBranch)) {
    throw new OperatorError(
      `${address} already has a branch named ${teamBranch}. Give the team another name.`,
    );
  }
  for (const branch of [baseBranch, teamBranch]) {
    await runGit(["update-ref", `${BRANCHES}${branch}`, base], { cwd: hub });
  }
  await runGit(["symbolic-ref", "HEAD", `${BRANCHES}${teamBranch}`], { cwd: hub });
}

export async function createHub(hub: string, repository: Repository): Promise<void> {
  try {
    await runGit(["init", "--quiet", "--bare", "--template=", hub]);
    await fillHub(hub, repository);
  } catch (error) {
    if (error instanceof CommandError) {
      throw new OperatorError(`Could not copy ${repository.address}: ${error.message}`);
    }
    throw error;
  }
}

export async function installPushCheck(hub: string, maxFileBytes: number): Promise<void> {
  const hooks = join(hub, "hooks");
  const hook = join(hooks, "pre-receive");
  const command = [process.execPath, siblingScript("pre-receive-main"), String(maxFileBytes)];
  await mkdir(hooks, { recursive: true });
  await writeFile(hook, `#!/bin/sh\nexec ${command.map(quoteForShell).join(" ")}\n`);
  await chmod(hook, 0o755);
  await runGit(["config", "core.hooksPath", hooks], { cwd: hub });
}
