import type { CallToolResult } from "@modelcontextprotocol/server";
import type { z } from "zod";

import { BoardError } from "../board/board-error.ts";

const FAILED = "The board could not do this. Try again.";

function logUnexpected(tool: string, error: unknown): never {
  if (error instanceof BoardError) {
    throw error;
  }
  console.error(`The board tool ${tool} failed:`, error);
  throw new BoardError(FAILED);
}

export async function answer<T extends z.ZodType<Record<string, unknown>>>(
  tool: string,
  work: () => z.infer<T> | Promise<z.infer<T>>,
): Promise<CallToolResult> {
  try {
    const structuredContent = await work();
    return {
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
      structuredContent,
    };
  } catch (error) {
    return logUnexpected(tool, error);
  }
}
