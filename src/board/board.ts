import { DatabaseSync } from "node:sqlite";

import {
  agentNameSchema,
  GENERAL,
  HUMAN,
  type Post,
  type Room,
  type RoomKind,
  SUPERVISOR,
} from "../contract/index.ts";
import { BoardError } from "./board-error.ts";
import {
  BOARD_TABLES,
  BUSY_TIMEOUT_MS,
  SELECT_ROOMS,
  selectLastSeq,
  toName,
  toPost,
  toRoom,
} from "./tables.ts";

export interface NewPost {
  author: string;
  room?: string | undefined;
  to?: string[] | undefined;
  body: string;
  replyTo?: number | undefined;
  attachments?: string[] | undefined;
  alreadyKnownTo?: string[] | undefined;
}

export interface PlacedPost {
  post: Post;
  room: Room;
}

interface RoomOrigin {
  createdBy: string | null;
  everyone: boolean;
}

const ALONE = "Name at least one other agent.";
const OUTSIDERS = [HUMAN, SUPERVISOR];

type PostListener = (recipients: string[]) => void;

const without = (names: string[], excluded: string): string[] =>
  [...new Set(names)].filter((name) => name !== excluded);

export class Board implements Disposable {
  readonly #database: DatabaseSync;
  #onPost: PostListener = () => undefined;

  constructor(path: string) {
    this.#database = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
    this.#database.exec(BOARD_TABLES);
    this.#addRoom(
      { name: GENERAL, kind: "channel", members: [] },
      { createdBy: null, everyone: true },
    );
  }

  [Symbol.dispose](): void {
    this.#database.close();
  }

  subscribe(onPost: PostListener): void {
    this.#onPost = onPost;
  }

  addAgent(name: string): void {
    agentNameSchema.parse(name);
    this.#transaction(() => {
      this.#database
        .prepare("INSERT INTO delivery_cursors (agent, seq) VALUES (?, ?)")
        .run(name, selectLastSeq(this.#database));
      this.#database
        .prepare(
          "INSERT INTO room_members (room, member) SELECT name, ? FROM rooms WHERE everyone = 1",
        )
        .run(name);
    });
  }

  removeAgent(name: string): void {
    this.#transaction(() => {
      this.#database.prepare("DELETE FROM room_members WHERE member = ?").run(name);
      this.#database.prepare("DELETE FROM delivery_cursors WHERE agent = ?").run(name);
    });
  }

  isAgent(name: string): boolean {
    return (
      this.#database.prepare("SELECT 1 FROM delivery_cursors WHERE agent = ?").get(name) !==
      undefined
    );
  }

  post(draft: NewPost): Post {
    const { post, recipients } = this.#transaction(() => this.#store(draft));
    this.#onPost(recipients);
    return post;
  }

  openRoom(author: string, members: string[], name: string | undefined): Room {
    return this.#transaction(() => {
      this.#requireAuthor(author);
      const others = without(members, author);
      if (name === undefined) {
        return this.#roomOfExactly(author, others);
      }
      if (others.length === 0) {
        throw new BoardError(ALONE);
      }
      this.#requireAgents(others);
      const room: Room = { name: `group:${name}`, kind: "group", members: [author, ...others] };
      if (this.#findRoom(room.name) !== undefined) {
        throw new BoardError(`There is already a group named ${name}. Choose another name.`);
      }
      this.#addRoom(room, { createdBy: author, everyone: false });
      return room;
    });
  }

  createChannel(author: string, name: string, members: string[] | undefined): Room {
    return this.#transaction(() => {
      this.#requireAuthor(author);
      if (this.#findRoom(name) !== undefined) {
        throw new BoardError(`There is already a channel named ${name}. Choose another name.`);
      }
      const others = without(members ?? this.#agents(), author);
      this.#requireAgents(others);
      const room: Room = { name, kind: "channel", members: [author, ...others] };
      this.#addRoom(room, { createdBy: author, everyone: members === undefined });
      return room;
    });
  }

  roomsOf(agent: string): Room[] {
    return this.#database
      .prepare(
        `${SELECT_ROOMS} WHERE name IN (SELECT room FROM room_members WHERE member = ?)
         ORDER BY rowid`,
      )
      .all(agent)
      .map(toRoom);
  }

  read(agent: string, roomName: string, after: number | undefined, limit: number): Post[] {
    const { name } = this.#requireRoom(agent, roomName);
    return after === undefined
      ? this.#database
          .prepare("SELECT * FROM posts WHERE room = ? ORDER BY seq DESC LIMIT ?")
          .all(name, limit)
          .map(toPost)
          .toReversed()
      : this.#database
          .prepare("SELECT * FROM posts WHERE room = ? AND seq > ? ORDER BY seq LIMIT ?")
          .all(name, after, limit)
          .map(toPost);
  }

  recentPosts(agent: string, limit: number): PlacedPost[] {
    return this.#place(
      this.#database
        .prepare(
          `SELECT * FROM posts WHERE room IN (SELECT room FROM room_members WHERE member = ?)
           ORDER BY seq DESC LIMIT ?`,
        )
        .all(agent, limit)
        .map(toPost)
        .toReversed(),
    );
  }

  pendingPosts(agent: string, given = 0): PlacedPost[] {
    return this.#place(
      this.#database
        .prepare(
          `SELECT posts.* FROM post_recipients JOIN posts USING (seq)
         WHERE agent = ?1
           AND seq > max(?2, (SELECT seq FROM delivery_cursors WHERE agent = ?1))
         ORDER BY seq`,
        )
        .all(agent, given)
        .map(toPost),
    );
  }

  moveCursor(agent: string, seq: number): void {
    this.#database.prepare("UPDATE delivery_cursors SET seq = ? WHERE agent = ?").run(seq, agent);
  }

  #place(posts: Post[]): PlacedPost[] {
    const rooms = new Map<string, Room>();
    return posts.map((post) => {
      const room = rooms.get(post.room) ?? this.#knownRoom(post.room);
      rooms.set(post.room, room);
      return { post, room };
    });
  }

  #store(draft: NewPost): { post: Post; recipients: string[] } {
    const { author, replyTo } = draft;
    this.#requireAuthor(author);
    const named = without(draft.to ?? [], author);
    const room =
      draft.room === undefined
        ? this.#roomOfExactly(author, named)
        : this.#requireRoom(author, draft.room);
    this.#checkReceivers(room, named);
    if (replyTo !== undefined) {
      this.#checkVisible(author, replyTo);
    }
    const others = without(room.members, author);
    if (others.length === 0 && room.kind !== "channel") {
      throw new BoardError(`Nobody else is in ${room.name} any more, so nobody would get this.`);
    }
    const receivers = room.kind === "dm" ? others : named;
    const post = toPost(
      this.#database
        .prepare(
          `INSERT INTO posts (room, author, receivers, body, reply_to, attachments, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          room.name,
          author,
          JSON.stringify(receivers),
          draft.body,
          replyTo ?? null,
          JSON.stringify(draft.attachments ?? []),
          new Date().toISOString(),
        ),
    );
    const uninvolved = [HUMAN, ...(draft.alreadyKnownTo ?? [])];
    const recipients = [...new Set([...others, ...receivers])].filter(
      (name) => !uninvolved.includes(name),
    );
    const addRecipient = this.#database.prepare(
      "INSERT INTO post_recipients (agent, seq) VALUES (?, ?)",
    );
    for (const recipient of recipients) {
      addRecipient.run(recipient, post.seq);
    }
    return { post, recipients };
  }

  #roomOfExactly(author: string, others: string[]): Room {
    if (others.length === 0) {
      throw new BoardError(ALONE);
    }
    const kind: RoomKind = others.length === 1 ? "dm" : "group";
    const members = [author, ...others].toSorted();
    const name = `${kind}:${members.join(",")}`;
    const existing = this.#findRoom(name);
    if (existing !== undefined) {
      this.#requireAgents(without(others, HUMAN));
      return existing;
    }
    this.#requireAgents(others);
    const room: Room = { name, kind, members };
    this.#addRoom(room, { createdBy: author, everyone: false });
    return room;
  }

  #checkReceivers(room: Room, receivers: string[]): void {
    const outside = receivers.filter((name) => !room.members.includes(name));
    if (outside.length === 0) {
      return;
    }
    if (room.kind !== "channel") {
      throw new BoardError(
        `${outside.join(", ")} is not in ${room.name}. Leave out room to post to exactly the receivers in to.`,
      );
    }
    this.#requireAgents(outside);
  }

  #checkVisible(author: string, seq: number): void {
    const visible = this.#database
      .prepare(
        `SELECT 1 FROM posts WHERE seq = ?1 AND (
           ?2 = '${HUMAN}'
           OR room IN (SELECT room FROM room_members WHERE member = ?2)
           OR EXISTS (SELECT 1 FROM post_recipients WHERE seq = ?1 AND agent = ?2)
         )`,
      )
      .get(seq, author);
    if (visible === undefined) {
      throw new BoardError(`You cannot reply to ${seq}: there is no such post in your rooms.`);
    }
  }

  #agents(): string[] {
    return this.#database
      .prepare("SELECT agent AS name FROM delivery_cursors ORDER BY rowid")
      .all()
      .map(toName);
  }

  #requireAuthor(name: string): void {
    if (!OUTSIDERS.includes(name) && !this.isAgent(name)) {
      throw new BoardError("You have left the team, so you cannot post any more.");
    }
  }

  #requireAgents(names: string[]): void {
    for (const name of names) {
      if (!this.isAgent(name)) {
        throw new BoardError(`There is no agent named ${name}.`);
      }
    }
  }

  #requireRoom(caller: string, name: string): Room {
    const room = this.#findRoom(name) ?? this.#findRoom(`#${name}`);
    if (OUTSIDERS.includes(caller)) {
      if (room === undefined) {
        throw new BoardError(`There is no room named ${name}.`);
      }
      return room;
    }
    if (room === undefined || !room.members.includes(caller)) {
      throw new BoardError(`You are not in a room named ${name}. The rooms tool lists your rooms.`);
    }
    return room;
  }

  #findRoom(name: string): Room | undefined {
    const row = this.#database.prepare(`${SELECT_ROOMS} WHERE name = ?`).get(name);
    return row === undefined ? undefined : toRoom(row);
  }

  #knownRoom(name: string): Room {
    const room = this.#findRoom(name);
    if (room === undefined) {
      throw new Error(`The board has posts in ${name}, but not the room`);
    }
    return room;
  }

  #addRoom({ name, kind, members }: Room, { createdBy, everyone }: RoomOrigin): void {
    this.#database
      .prepare(
        `INSERT OR IGNORE INTO rooms (name, kind, created_by, everyone, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(name, kind, createdBy, Number(everyone), new Date().toISOString());
    this.#addMembers(name, members);
  }

  #addMembers(room: string, members: string[]): void {
    const add = this.#database.prepare("INSERT INTO room_members (room, member) VALUES (?, ?)");
    for (const member of members) {
      add.run(room, member);
    }
  }

  #transaction<T>(work: () => T): T {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#database.exec("COMMIT");
      return result;
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }
}
