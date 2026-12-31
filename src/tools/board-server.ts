import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { z } from "zod";

import type { Board } from "../board/board.ts";
import { BoardError } from "../board/board-error.ts";
import { HUMAN } from "../contract/index.ts";
import { AccessTokens } from "./access-tokens.ts";
import { createBoardTools } from "./board-tools.ts";
import { McpSessions } from "./mcp-sessions.ts";
import { type OperatorAccess, SAY_PATH, sayRequestSchema } from "./operator-access.ts";
import type { AgentActions } from "./team-tools.ts";

const HOST = "127.0.0.1";
const MCP_PATH = "/mcp";

const addressSchema = z.object({ port: z.int() });

function respond(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function readPath(request: IncomingMessage): string {
  return (request.url ?? "/").split("?", 1).join();
}

function readSessionId(request: IncomingMessage): string | undefined {
  const id = request.headers["mcp-session-id"];
  return typeof id === "string" ? id : undefined;
}

export class BoardServer implements AsyncDisposable {
  readonly #board: Board;
  readonly #tokens = new AccessTokens();
  readonly #actions = new Map<string, AgentActions>();
  readonly #sessions: McpSessions;
  readonly #server: Server;
  readonly operatorAccess: OperatorAccess;

  private constructor(board: Board, attachments: string, server: Server) {
    this.#board = board;
    this.#sessions = new McpSessions((agent) =>
      createBoardTools(board, agent, attachments, this.#actionsOf(agent)),
    );
    this.#server = server;
    const { port } = addressSchema.parse(server.address());
    this.operatorAccess = { url: `http://${HOST}:${port}`, token: this.#tokens.issue(HUMAN) };
    server.on("request", (request: IncomingMessage, response: ServerResponse) => {
      this.#handle(request, response).catch((error: unknown) => {
        console.error("A board request failed:", error);
        response.destroy();
      });
    });
  }

  static async start(board: Board, attachments: string): Promise<BoardServer> {
    const server = createServer();
    server.listen(0, HOST);
    await once(server, "listening");
    return new BoardServer(board, attachments, server);
  }

  get mcpUrl(): string {
    return `${this.operatorAccess.url}${MCP_PATH}`;
  }

  admit(agent: string, actions: AgentActions): string {
    this.#actions.set(agent, actions);
    return this.#tokens.issue(agent);
  }

  async dismiss(agent: string): Promise<void> {
    this.#tokens.revoke(agent);
    this.#actions.delete(agent);
    await this.#sessions.closeAll(agent);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    const closed = once(this.#server, "close");
    this.#server.close();
    await this.#sessions.closeAll();
    this.#server.closeAllConnections();
    await closed;
  }

  #actionsOf(agent: string): AgentActions {
    const actions = this.#actions.get(agent);
    if (actions === undefined) {
      throw new Error(`${agent} has a token but was not admitted`);
    }
    return actions;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const caller = this.#tokens.findOwner(request.headers.authorization);
    if (caller === undefined) {
      response.setHeader("WWW-Authenticate", "Bearer");
      this.#refuse(request, response, 401, "no valid token");
      return;
    }
    switch (readPath(request)) {
      case MCP_PATH:
        await this.#handleMcp(caller, request, response);
        return;
      case SAY_PATH:
        await this.#handleSay(caller, request, response);
        return;
      default:
        respond(response, 404, { error: "There is nothing here." });
    }
  }

  async #handleMcp(
    caller: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (caller === HUMAN) {
      this.#refuse(request, response, 403, "the operator's token does not open the agents' tools");
      return;
    }
    const id = readSessionId(request);
    const access = this.#sessions.check(caller, id);
    switch (access) {
      case "foreign":
        this.#refuse(request, response, 403, `${caller} used a session of another agent`);
        return;
      case "unknown":
        respond(response, 404, {
          jsonrpc: "2.0",
          error: { code: -32_001, message: "Session not found" },
          id: null,
        });
        return;
      case "own":
      case "none":
        await this.#sessions.handle(caller, id, request, response);
        return;
      default:
        access satisfies never;
    }
  }

  async #handleSay(
    caller: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (caller !== HUMAN) {
      this.#refuse(request, response, 403, `${caller} tried to speak as a human`);
      return;
    }
    const wanted = sayRequestSchema.safeParse(await json(request).catch(() => undefined));
    if (!wanted.success) {
      respond(response, 400, { error: z.prettifyError(wanted.error) });
      return;
    }
    try {
      const { seq, room } = this.#board.post({ author: HUMAN, ...wanted.data });
      respond(response, 200, { seq, room });
    } catch (error) {
      if (!(error instanceof BoardError)) {
        throw error;
      }
      respond(response, 422, { error: error.message });
    }
  }

  #refuse(
    request: IncomingMessage,
    response: ServerResponse,
    status: 401 | 403,
    reason: string,
  ): void {
    const where = `${request.method} ${readPath(request)}`;
    console.error(
      `${new Date().toISOString()} The board refused ${where} with ${status}: ${reason}`,
    );
    respond(response, status, { error: `Refused: ${reason}.` });
  }
}
