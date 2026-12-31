import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import type { Writable } from "node:stream";

export interface UserMessage {
  type: "user";
  message: { role: "user"; content: string };
  parent_tool_use_id: null;
  priority?: "now";
  origin?: { kind: "human" };
}

export interface InterruptRequest {
  type: "control_request";
  request_id: string;
  request: { subtype: "interrupt" };
}

export function createInterrupt(): InterruptRequest {
  return {
    type: "control_request",
    request_id: randomUUID(),
    request: { subtype: "interrupt" },
  };
}

export function createUserMessage(
  content: string,
  options: Pick<UserMessage, "priority" | "origin"> = {},
): UserMessage {
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    ...options,
  };
}

export class AgentInput {
  readonly #stdin: Writable;
  readonly #log: string;
  #last: Promise<unknown> = Promise.resolve();

  constructor(stdin: Writable, log: string) {
    this.#stdin = stdin;
    this.#log = log;
    stdin.on("error", (error) => console.error(`stdin: ${error.message}`));
  }

  send(message: UserMessage | InterruptRequest): Promise<boolean> {
    const sent = this.#last.then(() => this.#write(`${JSON.stringify(message)}\n`));
    this.#last = sent.catch(() => undefined);
    return sent;
  }

  async #write(line: string): Promise<boolean> {
    if (!this.#stdin.writable) {
      return false;
    }
    await appendFile(this.#log, line, { mode: 0o600 });
    return new Promise((resolve) => {
      this.#stdin.write(line, (error) => resolve(error == null));
    });
  }
}
