import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

import { describeError } from "../team/operator-error.ts";

const execFileAsync = promisify(execFile);
const failureSchema = z.object({ stderr: z.string() });
const LOGIN_IN_ADDRESS = /(\w:\/\/)[^\s/@]+@/g;
const VARIABLES_OF_ANOTHER_REPOSITORY = new Set([
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_WORK_TREE",
]);

export class CommandError extends Error {
  override name = "CommandError";
}

export interface CommandOptions {
  cwd?: string;
  signal?: AbortSignal;
}

export function createCommandEnvironment(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !VARIABLES_OF_ANOTHER_REPOSITORY.has(name),
  );
  return {
    ...Object.fromEntries(inherited),
    GH_PROMPT_DISABLED: "1",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

function readFailure(error: unknown, signal: AbortSignal | undefined): string {
  if (signal?.aborted === true) {
    return "it took too long or was cancelled";
  }
  const stderr = failureSchema.safeParse(error).data?.stderr.trim() ?? "";
  return (stderr === "" ? describeError(error) : stderr).replaceAll(LOGIN_IN_ADDRESS, "$1");
}

export async function runCommand(
  command: string,
  args: string[],
  { cwd, signal }: CommandOptions = {},
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      cwd,
      signal,
      env: createCommandEnvironment(),
      maxBuffer: Number.POSITIVE_INFINITY,
    });
    return stdout.trimEnd();
  } catch (error) {
    throw new CommandError(readFailure(error, signal));
  }
}

export const runGit = (args: string[], options?: CommandOptions): Promise<string> =>
  runCommand("git", args, options);
