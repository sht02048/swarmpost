import { z } from "zod";

import { protocol } from "./protocol.ts";

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const MAX_NAME_LENGTH = 32;
const MAX_BODY_LENGTH = 2_000;
const MAX_READ_POSTS = 100;
const MAX_ATTACHMENTS = 10;
const RESERVED_NAMES = ["human", "supervisor", "all"];

/** Author of the posts that a person sends with `swarmpost say`. */
export const HUMAN = "human";

/** Author of the notices that the supervisor posts, such as who joined and who left. */
export const SUPERVISOR = "supervisor";

/** Channel that every team starts with. Every agent is in it. */
export const GENERAL = "#general";

/**
 * Name of an agent: lowercase letters, digits, and `-`. `human`, `supervisor`, and `all` are taken:
 * they stand for a person, the program that runs the team, and everyone in a room.
 */
export const agentNameSchema = z
  .string()
  .max(MAX_NAME_LENGTH)
  .regex(NAME, "must be lowercase letters, digits, and -")
  .refine((name) => !RESERVED_NAMES.includes(name), {
    message: "must not be human, supervisor, or all",
  });

/** Name of a channel: `#`, then lowercase letters, digits, and `-`. */
export const channelNameSchema = z
  .string()
  .max(MAX_NAME_LENGTH)
  .regex(/^#[a-z0-9][a-z0-9-]*$/, "must be # and then lowercase letters, digits, and -");

/** Text of a post. */
export const postBodySchema = z
  .string()
  .min(1)
  .max(
    MAX_BODY_LENGTH,
    "A post has at most 2,000 characters. Write the text to a file in the team's shared attachments folder and attach it with attachments.",
  );

/** Kind of a room. */
export const roomKindSchema = z.enum(["channel", "group", "dm"]);

/** Kind of a room. */
export type RoomKind = z.infer<typeof roomKindSchema>;

/**
 * A room and who is in it. The name shows the kind: `#general` is a channel, `group:design` a
 * group, and `dm:builder,lead` a DM.
 */
export const roomSchema = z.object({
  name: z.string(),
  kind: roomKindSchema,
  members: z.array(z.string()),
});

/** A room and who is in it. */
export type Room = z.infer<typeof roomSchema>;

/** One post on the board. `seq` counts across all rooms, and `to` is empty when it names nobody. */
export const postSchema = z.object({
  seq: z.int().positive(),
  room: z.string(),
  author: z.string(),
  to: z.array(z.string()),
  body: z.string(),
  reply_to: z.int().positive().nullable(),
  attachments: z.array(z.string()).describe("Absolute paths in the shared attachments folder"),
  createdAt: z.iso.datetime(),
});

/** One post on the board. */
export type Post = z.infer<typeof postSchema>;

/** Output of `swarmpost chat --json`: the posts after `--after`, oldest first, and every room. */
export const chatOutputSchema = z.object({
  protocol: z.literal(protocol),
  posts: z.array(postSchema),
  rooms: z.array(roomSchema),
});

/** Output of `swarmpost chat --json`. */
export type ChatOutput = z.infer<typeof chatOutputSchema>;

/** Where a new post went. */
export const postedSchema = z.object({ seq: z.int().positive(), room: z.string() });

/** Where a new post went. */
export type Posted = z.infer<typeof postedSchema>;

/** Output of `swarmpost say --json`. */
export const sayOutputSchema = z.object({ protocol: z.literal(protocol), post: postedSchema });

/** Output of `swarmpost say --json`. */
export type SayOutput = z.infer<typeof sayOutputSchema>;

/** Input of the board tool `send`. */
export const sendInputSchema = z
  .object({
    room: z.string().optional().describe("Room to post in, such as #general"),
    to: z
      .array(z.string())
      .optional()
      .describe("Agents that must get the post. Without room, it goes to a DM or group with them"),
    body: postBodySchema,
    reply_to: z.int().positive().optional().describe("Number of the post that this one answers"),
    attachments: z
      .array(z.string())
      .max(MAX_ATTACHMENTS)
      .optional()
      .describe("Paths of files in the team's shared attachments folder"),
  })
  .refine(({ room, to }) => room !== undefined || (to !== undefined && to.length > 0), {
    message: "Give a room, or the receivers in to.",
  });

/** Output of the board tool `send`. */
export const sendOutputSchema = postedSchema;

/** Input of the board tool `read`. */
export const readInputSchema = z.object({
  room: z.string(),
  after: z
    .int()
    .nonnegative()
    .optional()
    .describe("Read the first posts after this number. Without it, read the newest posts"),
  limit: z.int().positive().max(MAX_READ_POSTS).default(30),
});

/** Output of the board tool `read`: posts of one room, oldest first. */
export const readOutputSchema = z.object({ posts: z.array(postSchema) });

/** Output of the board tool `rooms`: the rooms that the caller is in. */
export const roomsOutputSchema = z.object({ rooms: z.array(roomSchema) });

/** Input of the board tool `open_room`. */
export const openRoomInputSchema = z.object({
  members: z.array(z.string()).min(1).describe("The other agents. You are always in the room"),
  name: z
    .string()
    .max(MAX_NAME_LENGTH)
    .regex(NAME, "must be lowercase letters, digits, and -")
    .optional()
    .describe("Name of a new group. Without it, you get the DM or group of exactly these agents"),
});

/** Output of the board tool `open_room`. */
export const openRoomOutputSchema = z.object({ room: roomSchema });
