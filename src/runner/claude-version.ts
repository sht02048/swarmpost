import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { describeError, OperatorError } from "../team/operator-error.ts";

const TIMEOUT_MS = 30_000;

const execFileAsync = promisify(execFile);

export async function readClaudeVersion(command: string, signal: AbortSignal): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, ["--version"], {
      env: { ...process.env, DISABLE_AUTOUPDATER: "1" },
      timeout: TIMEOUT_MS,
      signal,
    });
    return stdout.trim();
  } catch (error) {
    throw new OperatorError(`Could not run ${command} --version: ${describeError(error)}`);
  }
}
