import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

import {
  type AgentState,
  agentStateSchema,
  type AgentTool,
  agentToolSchema,
  type TeamState,
  teamStateSchema,
  type TokenUsage,
} from "../contract/index.ts";

const BUSY_TIMEOUT_MS = 5_000;

const SCHEMA = `
  BEGIN IMMEDIATE;
  CREATE TABLE IF NOT EXISTS team (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL,
    failure TEXT,
    claude_version TEXT,
    supervisor_pid INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS agents (
    name TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    soul_first_line TEXT NOT NULL,
    tools TEXT NOT NULL,
    state TEXT NOT NULL,
    current_tool TEXT,
    last_activity_at TEXT,
    cost_usd REAL NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_creation_tokens INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE IF NOT EXISTS pull_requests (
    url TEXT PRIMARY KEY,
    branch TEXT NOT NULL,
    agent TEXT NOT NULL,
    opened_at TEXT NOT NULL
  ) STRICT;
  COMMIT;
`;

const ADDED_AGENT_COLUMNS = new Map([
  ["first_input", "TEXT"],
  ["conversation_started", "INTEGER NOT NULL DEFAULT 1"],
  ["first_port", "INTEGER"],
]);

const stateRowSchema = z.object({ state: teamStateSchema });

const columnRowSchema = z.object({ name: z.string() });

const pullRequestRowSchema = z.object({ url: z.string() });

const teamRowSchema = z
  .object({
    state: teamStateSchema,
    failure: z.string().nullable(),
    claude_version: z.string().nullable(),
    supervisor_pid: z.int(),
    started_at: z.string(),
    ended_at: z.string().nullable(),
  })
  .transform((row) => ({
    state: row.state,
    failure: row.failure,
    claudeVersion: row.claude_version,
    supervisorPid: row.supervisor_pid,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }));

const agentRowSchema = z
  .object({
    name: z.string(),
    session_id: z.string(),
    soul_first_line: z.string(),
    tools: z.string(),
    state: agentStateSchema,
    current_tool: z.string().nullable(),
    last_activity_at: z.string().nullable(),
    cost_usd: z.number(),
    input_tokens: z.int(),
    output_tokens: z.int(),
    cache_read_tokens: z.int(),
    cache_creation_tokens: z.int(),
    first_input: z.string().nullable().default(null),
    conversation_started: z.int().default(1),
    first_port: z.int().nullable().default(null),
  })
  .transform((row) => ({
    name: row.name,
    sessionId: row.session_id,
    soulFirstLine: row.soul_first_line,
    tools: z.array(agentToolSchema).parse(JSON.parse(row.tools)),
    state: row.state,
    currentTool: row.current_tool,
    lastActivityAt: row.last_activity_at,
    costUsd: row.cost_usd,
    tokens: {
      input: row.input_tokens,
      output: row.output_tokens,
      cacheRead: row.cache_read_tokens,
      cacheCreation: row.cache_creation_tokens,
    },
    firstInput: row.first_input,
    conversationStarted: row.conversation_started === 1,
    firstPort: row.first_port,
  }));

export type TeamRecord = z.infer<typeof teamRowSchema>;
export type AgentRecord = z.infer<typeof agentRowSchema>;

export const isRunning = ({ state }: Pick<AgentRecord, "state">): boolean =>
  state === "working" || state === "idle";

export interface NewAgent {
  name: string;
  sessionId: string;
  soulFirstLine: string;
  tools: AgentTool[];
}

export interface AgentActivity {
  state: AgentState;
  currentTool: string | null;
  lastActivityAt: string;
  costUsd: number;
  tokens: TokenUsage;
}

export interface TeamSnapshot {
  team: TeamRecord;
  agents: AgentRecord[];
  pullRequests: string[];
}

function hasTable(database: DatabaseSync, name: string): boolean {
  return database.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name) !== undefined;
}

function readPullRequests(database: DatabaseSync): string[] {
  if (!hasTable(database, "pull_requests")) {
    return [];
  }
  const rows = database.prepare("SELECT url FROM pull_requests ORDER BY rowid").all();
  return z
    .array(pullRequestRowSchema)
    .parse(rows)
    .map(({ url }) => url);
}

function readSnapshot(database: DatabaseSync): TeamSnapshot | undefined {
  if (!hasTable(database, "team")) {
    return undefined;
  }
  const team = database.prepare("SELECT * FROM team").get();
  return team === undefined
    ? undefined
    : {
        team: teamRowSchema.parse(team),
        agents: z
          .array(agentRowSchema)
          .parse(database.prepare("SELECT * FROM agents ORDER BY rowid").all()),
        pullRequests: readPullRequests(database),
      };
}

export function readTeamDatabase(path: string): TeamSnapshot | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
  using database = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  return readSnapshot(database);
}

export class TeamDatabase implements Disposable {
  readonly #database: DatabaseSync;

  constructor(path: string) {
    this.#database = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
    this.#database.exec("PRAGMA journal_mode = WAL");
    this.#database.exec("PRAGMA synchronous = NORMAL");
    this.#database.exec(SCHEMA);
    this.#addMissingColumns();
  }

  [Symbol.dispose](): void {
    this.#database.close();
  }

  read(): TeamSnapshot | undefined {
    return readSnapshot(this.#database);
  }

  startTeam(supervisorPid: number): void {
    this.#database
      .prepare(
        "INSERT INTO team (id, state, supervisor_pid, started_at) VALUES (1, 'starting', ?, ?)",
      )
      .run(supervisorPid, new Date().toISOString());
  }

  setSupervisor(supervisorPid: number): void {
    this.#database.prepare("UPDATE team SET supervisor_pid = ?").run(supervisorPid);
  }

  setClaudeVersion(version: string): void {
    this.#database.prepare("UPDATE team SET claude_version = ?").run(version);
  }

  updateTeamState(): TeamState {
    const row = this.#database
      .prepare(
        `UPDATE team SET state =
         CASE WHEN EXISTS (SELECT 1 FROM agents WHERE state = 'working') THEN 'working' ELSE 'idle' END
         RETURNING state`,
      )
      .get();
    return stateRowSchema.parse(row).state;
  }

  endTeam(state: "finished" | "stopped" | "failed", failure: string | null): void {
    this.#database
      .prepare("UPDATE team SET state = ?, failure = ?, ended_at = ?")
      .run(state, failure, new Date().toISOString());
  }

  addAgent(agent: NewAgent): void {
    this.#database
      .prepare(
        `INSERT INTO agents (name, session_id, soul_first_line, tools, state, conversation_started)
         VALUES (?, ?, ?, ?, 'working', 0)`,
      )
      .run(agent.name, agent.sessionId, agent.soulFirstLine, JSON.stringify(agent.tools));
  }

  setFirstInput(name: string, input: string): void {
    this.#database.prepare("UPDATE agents SET first_input = ? WHERE name = ?").run(input, name);
  }

  startConversation(name: string): void {
    this.#database
      .prepare("UPDATE agents SET conversation_started = 1, first_input = NULL WHERE name = ?")
      .run(name);
  }

  setFirstPort(name: string, port: number): void {
    this.#database.prepare("UPDATE agents SET first_port = ? WHERE name = ?").run(port, name);
  }

  addPullRequest(url: string, branch: string, agent: string): void {
    this.#database
      .prepare(
        "INSERT OR IGNORE INTO pull_requests (url, branch, agent, opened_at) VALUES (?, ?, ?, ?)",
      )
      .run(url, branch, agent, new Date().toISOString());
  }

  removeAgent(name: string): void {
    this.#database.prepare("DELETE FROM agents WHERE name = ?").run(name);
  }

  setAgentActivity(name: string, activity: AgentActivity): void {
    this.#database
      .prepare(
        `UPDATE agents SET state = ?, current_tool = ?, last_activity_at = ?, cost_usd = ?,
         input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?
         WHERE name = ? AND state NOT IN ('gone', 'dead')`,
      )
      .run(
        activity.state,
        activity.currentTool,
        activity.lastActivityAt,
        activity.costUsd,
        activity.tokens.input,
        activity.tokens.output,
        activity.tokens.cacheRead,
        activity.tokens.cacheCreation,
        name,
      );
  }

  endAgent(name: string, state: "gone" | "dead"): void {
    this.#database
      .prepare("UPDATE agents SET state = ?, current_tool = NULL WHERE name = ?")
      .run(state, name);
  }

  reviveAgent(name: string): void {
    this.#database.prepare("UPDATE agents SET state = 'working' WHERE name = ?").run(name);
  }

  #addMissingColumns(): void {
    const present = z
      .array(columnRowSchema)
      .parse(this.#database.prepare("SELECT name FROM pragma_table_info('agents')").all())
      .map(({ name }) => name);
    for (const [name, type] of ADDED_AGENT_COLUMNS) {
      if (!present.includes(name)) {
        this.#database.exec(`ALTER TABLE agents ADD COLUMN ${name} ${type}`);
      }
    }
  }
}
