import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { describeError } from "../team/operator-error.ts";
import { createCommandEnvironment, runGit } from "./command.ts";
import { siblingScript } from "./repository.ts";

const LAST_PUSH_MS = 5_000;

const escapeForRemoteHelper = (text: string): string =>
  text.replaceAll("%", "%%").replaceAll(" ", "% ");

export class HubServer implements AsyncDisposable {
  readonly socket: string;
  readonly #hub: string;
  readonly #server: Server;
  readonly #services = new Map<ChildProcess, Promise<unknown>>();

  private constructor(hub: string, socket: string, server: Server) {
    this.#hub = hub;
    this.socket = socket;
    this.#server = server;
    server.on("connection", (connection) => this.#serve(connection));
  }

  static async start(hub: string): Promise<HubServer> {
    const directory = await mkdtemp(join(await realpath(tmpdir()), "swarmpost-"));
    const socket = join(directory, "hub.sock");
    const server = createServer({ allowHalfOpen: true });
    server.listen(socket);
    await once(server, "listening");
    return new HubServer(hub, socket, server);
  }

  async reconnect(clone: string): Promise<void> {
    const settings = join(clone, ".git/config");
    for (const path of [dirname(settings), settings]) {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new Error(`${path} is a link, so its origin cannot be changed safely`);
      }
    }
    await runGit(["config", "--file", settings, "remote.origin.url", this.#address]);
  }

  async clone(directory: string, branch: string): Promise<void> {
    const settings = [
      "protocol.ext.allow=always",
      "branch.autoSetupMerge=false",
      "push.default=current",
      "credential.helper=",
      "commit.gpgSign=false",
    ];
    await rm(directory, { recursive: true, force: true });
    await runGit([
      "-c",
      "protocol.ext.allow=always",
      "-c",
      "core.hooksPath=/dev/null",
      "clone",
      "--quiet",
      "--template=",
      ...settings.flatMap((setting) => ["--config", setting]),
      "--origin",
      "origin",
      "--branch",
      branch,
      this.#address,
      directory,
    ]);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#server.close();
    await Promise.race([
      Promise.all(this.#services.values()),
      delay(LAST_PUSH_MS, undefined, { ref: false }),
    ]);
    for (const service of this.#services.keys()) {
      service.kill();
    }
    await rm(dirname(this.socket), { recursive: true, force: true });
  }

  get #address(): string {
    const client = [process.execPath, siblingScript("hub-client-main"), this.socket];
    return `ext::${client.map(escapeForRemoteHelper).join(" ")} %G/${basename(this.#hub)}`;
  }

  #serve(connection: Socket): void {
    const service = spawn(
      "git",
      [
        "daemon",
        "--inetd",
        "--log-destination=stderr",
        "--export-all",
        "--enable=receive-pack",
        `--base-path=${dirname(this.#hub)}`,
        "--strict-paths",
        this.#hub,
      ],
      { env: createCommandEnvironment(), stdio: ["pipe", "pipe", "inherit"] },
    );
    const ended = once(service, "close").catch((error: unknown) => {
      console.error(`Could not serve the hub: ${describeError(error)}`);
      connection.destroy();
    });
    this.#services.set(
      service,
      ended.finally(() => this.#services.delete(service)),
    );
    service.stdin.on("error", () => undefined);
    connection.on("error", () => service.stdin.end());
    connection.pipe(service.stdin);
    service.stdout.pipe(connection);
  }
}
