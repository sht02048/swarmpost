import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { McpServer } from "@modelcontextprotocol/server";

interface Session {
  agent: string;
  transport: NodeStreamableHTTPServerTransport;
}

export type SessionAccess = "own" | "none" | "unknown" | "foreign";

export class McpSessions {
  readonly #sessions = new Map<string, Session>();
  readonly #createServer: (agent: string) => McpServer;

  constructor(createServer: (agent: string) => McpServer) {
    this.#createServer = createServer;
  }

  check(agent: string, id: string | undefined): SessionAccess {
    if (id === undefined) {
      return "none";
    }
    const session = this.#sessions.get(id);
    if (session === undefined) {
      return "unknown";
    }
    return session.agent === agent ? "own" : "foreign";
  }

  async handle(
    agent: string,
    id: string | undefined,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const session = id === undefined ? undefined : this.#sessions.get(id);
    if (session !== undefined) {
      await session.transport.handleRequest(request, response);
      return;
    }
    const transport = await this.#open(agent);
    await transport.handleRequest(request, response);
    if (transport.sessionId === undefined) {
      await transport.close();
    }
  }

  async closeAll(agent?: string): Promise<void> {
    const closing = [...this.#sessions.values()].filter(
      (session) => agent === undefined || session.agent === agent,
    );
    await Promise.all(closing.map(({ transport }) => transport.close()));
  }

  async #open(agent: string): Promise<NodeStreamableHTTPServerTransport> {
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        this.#sessions.set(id, { agent, transport });
      },
    });
    const server = this.#createServer(agent);
    server.server.onclose = () => {
      if (transport.sessionId !== undefined) {
        this.#sessions.delete(transport.sessionId);
      }
    };
    await server.connect(transport);
    return transport;
  }
}
