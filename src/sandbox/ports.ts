import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";

import { BoardError } from "../board/board-error.ts";
import { TERMINATION_GRACE_MS } from "../runner/process-tree.ts";
import { portLocksDirectory } from "../team/config.ts";
import { describeError, hasErrorCode } from "../team/operator-error.ts";
import { holdLock } from "../team/supervisor-lock.ts";

const FIRST_PORT = 41_000;
const LAST_PORT = 48_999;
const RANGE_SIZE = 20;
const LOOPBACK = ["127.0.0.1", "::1"];
const LSOF_FOLDERS = "/usr/sbin:/usr/bin";
const POLL_MS = 100;

const execFileAsync = promisify(execFile);
const partialOutputSchema = z.object({ code: z.number(), stdout: z.string() });

export interface PortRange {
  first: number;
  last: number;
}

const rangeFrom = (first: number): PortRange => ({ first, last: first + RANGE_SIZE - 1 });

function isListening(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    const settle = (listening: boolean): void => {
      socket.destroy();
      resolve(listening);
    };
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

async function isFree({ first, last }: PortRange): Promise<boolean> {
  const ports = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const answers = await Promise.all(
    ports.flatMap((port) => LOOPBACK.map((host) => isListening(port, host))),
  );
  return !answers.includes(true);
}

export class PortRanges implements Disposable {
  readonly #locks = portLocksDirectory();
  readonly #held = new Map<number, Disposable>();

  async take(preferred: number | null): Promise<PortRange> {
    mkdirSync(this.#locks, { recursive: true, mode: 0o700 });
    for (const first of this.#candidates(preferred)) {
      if (await this.#hold(first)) {
        return rangeFrom(first);
      }
    }
    throw new BoardError(
      `Every range of ports from ${FIRST_PORT} to ${LAST_PORT} is in use, so no agent can have local-ports now.`,
    );
  }

  release({ first }: PortRange): void {
    this.#held.get(first)?.[Symbol.dispose]();
    this.#held.delete(first);
  }

  async endServersLeftOn(first: number, folder: string): Promise<void> {
    mkdirSync(this.#locks, { recursive: true, mode: 0o700 });
    using lock = holdLock(join(this.#locks, `${first}.lock`), 0);
    if (lock !== undefined) {
      await endServersOn(rangeFrom(first), folder);
    }
  }

  [Symbol.dispose](): void {
    for (const first of this.#held.keys()) {
      this.release(rangeFrom(first));
    }
  }

  *#candidates(preferred: number | null): Generator<number> {
    if (preferred !== null) {
      yield preferred;
    }
    for (let first = FIRST_PORT; first < LAST_PORT; first += RANGE_SIZE) {
      yield first;
    }
  }

  async #hold(first: number): Promise<boolean> {
    if (this.#held.has(first)) {
      return false;
    }
    const lock = holdLock(join(this.#locks, `${first}.lock`), 0);
    if (lock === undefined) {
      return false;
    }
    this.#held.set(first, lock);
    if (await isFree(rangeFrom(first))) {
      return true;
    }
    this.release(rangeFrom(first));
    return false;
  }
}

async function runLsof(args: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("lsof", ["-nP", "-a", ...args], {
      env: { ...process.env, PATH: `${process.env["PATH"] ?? ""}:${LSOF_FOLDERS}` },
    });
    return stdout.split("\n");
  } catch (error) {
    const partial = partialOutputSchema.safeParse(error);
    if (!partial.success) {
      throw error;
    }
    return partial.data.stdout.split("\n");
  }
}

async function findServers({ first, last }: PortRange, folder: string): Promise<number[]> {
  const listeners = await runLsof(["-t", `-iTCP:${first}-${last}`, "-sTCP:LISTEN"]);
  const pids = listeners.filter((line) => line !== "" && line !== String(process.pid));
  if (pids.length === 0) {
    return [];
  }
  const servers: number[] = [];
  let pid = 0;
  for (const line of await runLsof(["-p", pids.join(","), "-d", "cwd", "-Fpn"])) {
    if (line.startsWith("p")) {
      pid = Number(line.slice(1));
    } else if (line === `n${folder}` || line.startsWith(`n${folder}/`)) {
      servers.push(pid);
    }
  }
  return servers;
}

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!hasErrorCode(error, "ESRCH")) {
      throw error;
    }
  }
}

async function signalUntilGone(range: PortRange, folder: string): Promise<void> {
  const deadline = Date.now() + TERMINATION_GRACE_MS;
  let servers = await findServers(range, folder);
  for (const pid of servers) {
    signalProcess(pid, "SIGTERM");
  }
  while (servers.length > 0 && Date.now() < deadline) {
    await delay(POLL_MS);
    servers = await findServers(range, folder);
  }
  for (const pid of servers) {
    signalProcess(pid, "SIGKILL");
  }
}

export async function endServersOn(range: PortRange, folder: string): Promise<void> {
  try {
    await signalUntilGone(range, folder);
  } catch (error) {
    console.error(
      `Could not look for servers on ports ${range.first} to ${range.last}: ${describeError(error)}`,
    );
  }
}
