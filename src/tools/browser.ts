import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { BoardError } from "../board/board-error.ts";
import type { BrowserOutput } from "../contract/index.ts";
import { signalGroup, TERMINATION_GRACE_MS } from "../runner/process-tree.ts";
import { CREDENTIAL_VARIABLES } from "../sandbox/environment.ts";
import { describeError } from "../team/operator-error.ts";

const LONGEST_RUN_MS = 5 * 60_000;
const OUTPUT_DRAIN_MS = 1_000;
const MAX_OUTPUT_LENGTH = 50_000;
const CUT = "\n[swarmpost cut the rest]";

export interface BrowserRun {
  command: string;
  args: string[];
  directory: string;
  signal: AbortSignal;
}

function createBrowserEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !CREDENTIAL_VARIABLES.includes(name)),
  );
}

function collect(stream: Readable): () => string {
  let text = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    if (text.length <= MAX_OUTPUT_LENGTH) {
      text += chunk;
    }
  });
  return () => (text.length > MAX_OUTPUT_LENGTH ? text.slice(0, MAX_OUTPUT_LENGTH) + CUT : text);
}

async function endGroup(browser: ChildProcess, closed: Promise<unknown>): Promise<void> {
  if (browser.pid === undefined) {
    return;
  }
  signalGroup(browser.pid, "SIGTERM");
  await Promise.race([closed, delay(TERMINATION_GRACE_MS, undefined, { ref: false })]);
  signalGroup(browser.pid, "SIGKILL");
}

export async function runBrowser(run: BrowserRun): Promise<BrowserOutput> {
  const { command, args, directory, signal } = run;
  signal.throwIfAborted();
  const browser = spawn(command, args, {
    cwd: directory,
    env: createBrowserEnvironment(),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const readStdout = collect(browser.stdout);
  const readStderr = collect(browser.stderr);
  const closed = once(browser, "close").catch(() => undefined);
  const limit = AbortSignal.any([signal, AbortSignal.timeout(LONGEST_RUN_MS)]);
  const cancel = (): void => void endGroup(browser, closed);
  limit.addEventListener("abort", cancel, { once: true });
  try {
    await once(browser, "exit");
  } catch (error) {
    throw new BoardError(`Could not run the browser command: ${describeError(error)}`);
  } finally {
    limit.removeEventListener("abort", cancel);
  }
  if (signal.aborted) {
    throw new BoardError("The browser command was ended, because its agent ended.");
  }
  if (limit.aborted) {
    throw new BoardError("The browser command took longer than 5 minutes, so it was ended.");
  }
  await Promise.race([closed, delay(OUTPUT_DRAIN_MS, undefined, { ref: false })]);
  browser.stdout.destroy();
  browser.stderr.destroy();
  return { exitCode: browser.exitCode, stdout: readStdout(), stderr: readStderr() };
}
