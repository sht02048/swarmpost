import { appendFile } from "node:fs/promises";
import type { Writable } from "node:stream";

export interface UserMessage {
  type: "user";
  message: { role: "user"; content: string };
  parent_tool_use_id: null;
}

export interface AgentInput {
  stdin: Writable;
  log: string;
}

export function createUserMessage(content: string): UserMessage {
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
}

export async function deliver(input: AgentInput, message: UserMessage): Promise<void> {
  const line = `${JSON.stringify(message)}\n`;
  await appendFile(input.log, line, { mode: 0o600 });
  input.stdin.write(line);
}
