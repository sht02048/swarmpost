import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";

import type { Board } from "../board/board.ts";
import { BoardError } from "../board/board-error.ts";
import {
  HUMAN,
  openRoomInputSchema,
  openRoomOutputSchema,
  readInputSchema,
  readOutputSchema,
  roomsOutputSchema,
  sendInputSchema,
  sendOutputSchema,
} from "../contract/index.ts";
import { maskHumanHeader } from "../delivery/format.ts";
import { resolveAttachments } from "./attachments.ts";

const FAILED = "The board could not do this. Try again.";

function logUnexpected(tool: string, error: unknown): never {
  if (error instanceof BoardError) {
    throw error;
  }
  console.error(`The board tool ${tool} failed:`, error);
  throw new BoardError(FAILED);
}

async function answer<T extends z.ZodType<Record<string, unknown>>>(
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

export function createBoardTools(board: Board, agent: string, attachments: string): McpServer {
  const server = new McpServer({ name: "swarmpost-board", version: "1.0.0" });
  server.registerTool(
    "send",
    {
      description:
        "Post to the team's board. Give room for a channel, group, or DM that you are in, or only to for a DM (one receiver) or group (several). The answer has the number of your post.",
      inputSchema: sendInputSchema,
      outputSchema: sendOutputSchema,
    },
    ({ room, to, body, reply_to: replyTo, attachments: paths = [] }) =>
      answer<typeof sendOutputSchema>("send", async () => {
        const files = await resolveAttachments(attachments, paths);
        const post = board.post({ author: agent, room, to, body, replyTo, attachments: files });
        return { seq: post.seq, room: post.room };
      }),
  );
  server.registerTool(
    "read",
    {
      description:
        "Read posts of a room that you are in, oldest first. New posts reach you on their own, so use it only to catch up.",
      inputSchema: readInputSchema,
      outputSchema: readOutputSchema,
    },
    ({ room, after, limit }) =>
      answer<typeof readOutputSchema>("read", () => ({
        posts: board.read(agent, room, after, limit).map((post) =>
          post.author === HUMAN
            ? post
            : {
                ...post,
                body: maskHumanHeader(post.body),
                attachments: post.attachments.map(maskHumanHeader),
              },
        ),
      })),
  );
  server.registerTool(
    "rooms",
    {
      description: "List the rooms that you are in and who else is in them.",
      outputSchema: roomsOutputSchema,
    },
    () => answer<typeof roomsOutputSchema>("rooms", () => ({ rooms: board.roomsOf(agent) })),
  );
  server.registerTool(
    "open_room",
    {
      description: "Open a group with other agents. Every agent may do this.",
      inputSchema: openRoomInputSchema,
      outputSchema: openRoomOutputSchema,
    },
    ({ members, name }) =>
      answer<typeof openRoomOutputSchema>("open_room", () => ({
        room: board.openRoom(agent, members, name),
      })),
  );
  return server;
}
