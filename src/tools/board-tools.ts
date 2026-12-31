import { McpServer } from "@modelcontextprotocol/server";

import type { Board } from "../board/board.ts";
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
import { answer } from "./answer.ts";
import { resolveAttachments } from "./attachments.ts";
import { addBrowserTool } from "./browser-tool.ts";
import { addGitHubTools } from "./github-tools.ts";
import { addDoneTool, addLeadTools, type AgentActions } from "./team-tools.ts";

export function createBoardTools(
  board: Board,
  agent: string,
  attachments: string,
  actions: AgentActions,
): McpServer {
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
  addDoneTool(server, agent, actions);
  if (actions.asLead !== undefined) {
    addLeadTools(server, board, agent, actions.asLead);
  }
  if (actions.onGitHub !== undefined) {
    addGitHubTools(server, actions.onGitHub);
  }
  if (actions.runBrowser !== undefined) {
    addBrowserTool(server, actions.runBrowser);
  }
  return server;
}
