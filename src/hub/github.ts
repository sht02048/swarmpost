import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

import { BoardError } from "../board/board-error.ts";
import type { OpenPrInput, OpenPrOutput, PushOutput } from "../contract/index.ts";
import { describeError } from "../team/operator-error.ts";
import { CommandError, runCommand, runGit } from "./command.ts";
import { BRANCHES, readBranches, REMOTE, type Repository } from "./repository.ts";
import { findSecrets } from "./secrets.ts";

const JOB_MS = 5 * 60_000;
const LAST_JOB_MS = 10_000;

const linkSchema = z.url({ protocol: /^https?$/ });

export interface GitHubOptions {
  hub: string;
  repository: Repository;
  command: string;
}

export class GitHub implements AsyncDisposable {
  readonly #options: GitHubOptions;
  readonly #following = new AbortController();
  readonly #cancelled = new AbortController();
  readonly #copied = new Map<string, string>();
  #lastSeen = "";
  #lastJob: Promise<unknown> = Promise.resolve();

  constructor(options: GitHubOptions) {
    this.#options = options;
  }

  async follow(everyMs: number): Promise<void> {
    const { signal } = this.#following;
    while (!signal.aborted) {
      try {
        await this.#enqueue((job) => this.#copyWhenChanged(job));
      } catch (error) {
        console.error(`Could not read the hub's branches: ${describeError(error)}`);
      }
      await delay(everyMs, undefined, { signal }).catch(() => undefined);
    }
  }

  copyAll(timeoutMs: number): Promise<void> {
    return this.#enqueue((job) =>
      this.#copyWhenChanged(AbortSignal.any([job, AbortSignal.timeout(timeoutMs)])),
    );
  }

  push(branch: string): Promise<PushOutput> {
    return this.#enqueue((job) => this.#pushForAgent(branch, job));
  }

  openPr(
    { branch, title, body }: OpenPrInput,
    onOpened: (url: string) => void,
  ): Promise<OpenPrOutput> {
    const { hub, repository, command } = this.#options;
    const [secret] = findSecrets(`${title}\n${body}`, () => false);
    if (secret !== undefined) {
      throw new BoardError(`The title or body has what looks like ${secret.kind}. Take it out.`);
    }
    return this.#enqueue(async (job) => {
      await this.#pushForAgent(branch, job);
      const target = ["--repo", repository.address, "--base", repository.baseBranch];
      const text = ["--head", branch, "--title", title, "--body", body];
      const output = await runCommand(command, ["pr", "create", ...target, ...text], {
        cwd: hub,
        signal: job,
      }).catch((error: unknown) => {
        const reason = `Could not open the pull request: ${describeError(error)}`;
        console.error(`${new Date().toISOString()} ${branch} "${title}": ${reason}`);
        throw new BoardError(reason);
      });
      const url = linkSchema.safeParse(output.split("\n").at(-1)?.trim());
      if (!url.success) {
        throw new BoardError("The pull request may be open, but GitHub's answer had no link.");
      }
      onOpened(url.data);
      return { url: url.data };
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#following.abort();
    await Promise.race([this.#lastJob, delay(LAST_JOB_MS, undefined, { ref: false })]);
    this.#cancelled.abort();
    await this.#lastJob;
  }

  #enqueue<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const job = this.#lastJob.then(() =>
      work(AbortSignal.any([this.#cancelled.signal, AbortSignal.timeout(JOB_MS)])),
    );
    this.#lastJob = job.catch(() => undefined);
    return job;
  }

  async #readTeamBranches(): Promise<{ branches: Map<string, string>; base: string | undefined }> {
    const { hub, repository } = this.#options;
    const branches = await readBranches(hub, BRANCHES);
    const base = branches.get(repository.baseBranch);
    branches.delete(repository.baseBranch);
    return { branches, base };
  }

  async #copyWhenChanged(signal: AbortSignal): Promise<void> {
    const { branches, base } = await this.#readTeamBranches();
    const seen = JSON.stringify([...branches]);
    if (seen === this.#lastSeen) {
      return;
    }
    this.#lastSeen = seen;
    for (const [branch, commit] of branches) {
      if (commit !== base && this.#copied.get(branch) !== commit) {
        await this.#copy(branch, commit, signal).catch((error: unknown) => {
          const time = new Date().toISOString();
          console.error(`${time} Could not copy ${branch} to GitHub: ${describeError(error)}`);
        });
      }
    }
  }

  async #pushForAgent(branch: string, signal: AbortSignal): Promise<PushOutput> {
    const { branches } = await this.#readTeamBranches();
    const commit = branches.get(branch);
    if (commit === undefined) {
      throw new BoardError(
        `The team has no branch named ${branch} in its hub. It has ${[...branches.keys()].join(", ")}. Push the branch to origin first.`,
      );
    }
    try {
      await this.#copy(branch, commit, signal);
    } catch (error) {
      if (error instanceof CommandError) {
        throw new BoardError(`Could not push ${branch} to GitHub: ${error.message}`);
      }
      throw error;
    }
    return { branch, commit };
  }

  async #copy(branch: string, commit: string, signal: AbortSignal): Promise<void> {
    const options = ["--quiet", "--no-follow-tags", "--recurse-submodules=no"];
    await runGit(["push", ...options, REMOTE, `${commit}:${BRANCHES}${branch}`], {
      cwd: this.#options.hub,
      signal,
    });
    this.#copied.set(branch, commit);
  }
}
