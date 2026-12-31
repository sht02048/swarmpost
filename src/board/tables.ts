import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

import { type Post, postSchema, type Room, roomSchema } from "../contract/index.ts";

export const BUSY_TIMEOUT_MS = 5_000;

export const BOARD_TABLES = `
  BEGIN IMMEDIATE;
  CREATE TABLE IF NOT EXISTS rooms (
    name TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    created_by TEXT,
    everyone INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_members (
    room TEXT NOT NULL REFERENCES rooms (name),
    member TEXT NOT NULL,
    PRIMARY KEY (room, member)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS posts (
    seq INTEGER PRIMARY KEY,
    room TEXT NOT NULL REFERENCES rooms (name),
    author TEXT NOT NULL,
    receivers TEXT NOT NULL,
    body TEXT NOT NULL,
    reply_to INTEGER REFERENCES posts (seq),
    attachments TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS posts_by_room ON posts (room, seq);
  CREATE TABLE IF NOT EXISTS post_recipients (
    agent TEXT NOT NULL,
    seq INTEGER NOT NULL REFERENCES posts (seq),
    PRIMARY KEY (agent, seq)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS delivery_cursors (
    agent TEXT PRIMARY KEY,
    seq INTEGER NOT NULL
  ) STRICT;
  COMMIT;
`;

const parseJson = (text: string): unknown => JSON.parse(text);

const postRowSchema = z
  .object({
    seq: z.int(),
    room: z.string(),
    author: z.string(),
    receivers: z.string(),
    body: z.string(),
    reply_to: z.int().nullable(),
    attachments: z.string(),
    created_at: z.string(),
  })
  .transform((row) => ({
    seq: row.seq,
    room: row.room,
    author: row.author,
    to: parseJson(row.receivers),
    body: row.body,
    reply_to: row.reply_to,
    attachments: parseJson(row.attachments),
    createdAt: row.created_at,
  }))
  .pipe(postSchema);

const roomRowSchema = z
  .object({ name: z.string(), kind: z.string(), members: z.string() })
  .transform((row) => ({ ...row, members: parseJson(row.members) }))
  .pipe(roomSchema);

const seqRowSchema = z.object({ seq: z.int() });
const nameRowSchema = z.object({ name: z.string() });

export const SELECT_ROOMS = `
  SELECT name, kind, (
    SELECT json_group_array(member ORDER BY rowid) FROM room_members WHERE room = rooms.name
  ) AS members
  FROM rooms
`;

export const toPost = (row: unknown): Post => postRowSchema.parse(row);
export const toRoom = (row: unknown): Room => roomRowSchema.parse(row);
export const toName = (row: unknown): string => nameRowSchema.parse(row).name;
export const toSeq = (row: unknown): number => seqRowSchema.parse(row).seq;

export interface BoardView {
  posts: Post[];
  rooms: Room[];
}

function openBoard(path: string): DatabaseSync | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
  const database = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  const created = database
    .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'delivery_cursors'")
    .get();
  if (created === undefined) {
    database.close();
    return undefined;
  }
  return database;
}

export function selectLastSeq(database: DatabaseSync): number {
  return toSeq(database.prepare("SELECT coalesce(max(seq), 0) AS seq FROM posts").get());
}

export function readLastSeq(path: string): number | undefined {
  using database = openBoard(path);
  return database === undefined ? undefined : selectLastSeq(database);
}

export function readBoard(path: string, after: number): BoardView | undefined {
  using database = openBoard(path);
  return database === undefined
    ? undefined
    : {
        posts: database
          .prepare("SELECT * FROM posts WHERE seq > ? ORDER BY seq")
          .all(after)
          .map(toPost),
        rooms: database.prepare(`${SELECT_ROOMS} ORDER BY rowid`).all().map(toRoom),
      };
}
