import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";
import { z } from "zod";

import { agentMcpConfigSchema } from "../src/contract/index.ts";

const textContentSchema = z.array(z.object({ type: z.literal("text"), text: z.string() }));

export interface BoardAnswer {
  isError: boolean;
  text: string;
  output: unknown;
}

export interface BoardAddress {
  url: string;
  headers: Record<string, string>;
}

export function readBoardAddress(configPath: string): BoardAddress {
  const { board } = agentMcpConfigSchema.parse(
    JSON.parse(readFileSync(configPath, "utf8")),
  ).mcpServers;
  return { url: board.url, headers: { ...board.headers } };
}

export class BoardClient implements AsyncDisposable {
  readonly address: BoardAddress;
  readonly #client: Client;
  readonly #transport: StreamableHTTPClientTransport;

  private constructor(
    address: BoardAddress,
    client: Client,
    transport: StreamableHTTPClientTransport,
  ) {
    this.address = address;
    this.#client = client;
    this.#transport = transport;
  }

  static async fromConfig(configPath: string): Promise<BoardClient> {
    const address = readBoardAddress(configPath);
    const client = new Client({ name: "swarmpost-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(address.url), {
      requestInit: { headers: address.headers },
    });
    await client.connect(transport);
    return new BoardClient(address, client, transport);
  }

  get sessionId(): string {
    return this.#transport.sessionId ?? "";
  }

  async toolNames(): Promise<string[]> {
    return (await this.#client.listTools()).tools.map(({ name }) => name).toSorted();
  }

  async call(tool: string, input: object): Promise<BoardAnswer> {
    const result = await this.#client.callTool({ name: tool, arguments: { ...input } });
    return {
      isError: result.isError === true,
      text: textContentSchema
        .parse(result.content)
        .map(({ text }) => text)
        .join("\n"),
      output: result.structuredContent,
    };
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#client.close();
  }
}
