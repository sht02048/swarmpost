import { HUMAN, type Post, type Room } from "../contract/index.ts";
import { createUserMessage, type UserMessage } from "./input.ts";

const HUMAN_HEADER = `[${HUMAN}]`;
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const FULL_WIDTH_OFFSET = 0xfee0;
const INVISIBLE = "\\p{Cf}\\p{Default_Ignorable_Code_Point}";
const HUMAN_LETTERS = HUMAN.split("").map(
  (letter) => `[${letter}${String.fromCharCode(letter.charCodeAt(0) + FULL_WIDTH_OFFSET)}]`,
);
const HUMAN_LOOKALIKE = new RegExp(
  `[\\[［【](?=[\\s${INVISIBLE}]*${HUMAN_LETTERS.join(`[${INVISIBLE}]*`)})`,
  "giu",
);

export function maskHumanHeader(text: string): string {
  return text.replaceAll(HUMAN_LOOKALIKE, "⟦");
}

function quote(text: string): string {
  return maskHumanHeader(text)
    .split(LINE_BREAK)
    .map((line) => `│ ${line}`)
    .join("\n");
}

function describeDetails(post: Post): string[] {
  return [
    ...(post.reply_to === null ? [] : [`reply_to: ${post.reply_to}`]),
    ...(post.attachments.length === 0
      ? []
      : ["attachments:", ...post.attachments.map((path) => quote(path))]),
  ];
}

function formatHumanPost(post: Post, place: string): UserMessage {
  const lines = [`${HUMAN_HEADER} ${place} · ${post.seq}`, ...describeDetails(post), post.body];
  return createUserMessage(lines.join("\n"), { priority: "now", origin: { kind: "human" } });
}

export function formatPost(post: Post, room: Room): UserMessage {
  const place = room.kind === "dm" ? "DM" : room.name;
  if (post.author === HUMAN) {
    return formatHumanPost(post, place);
  }
  const receivers = post.to.length === 0 ? "all" : post.to.join(", ");
  const lines = [
    `[board ${place} · ${post.author} → ${receivers} · ${post.seq}]`,
    ...describeDetails(post),
    quote(post.body),
  ];
  return createUserMessage(lines.join("\n"), { priority: "now" });
}

export function formatSummary(posts: Post[]): UserMessage {
  const byRoom = Map.groupBy(posts, ({ room }) => room);
  const lines = [...byRoom].map(([room, unread]) => {
    const after = Math.min(...unread.map(({ seq }) => seq)) - 1;
    return `[board] ${unread.length} more unread posts in ${room} — use read (after: ${after})`;
  });
  return createUserMessage(lines.join("\n"), { priority: "now" });
}
