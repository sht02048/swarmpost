import type { Board, PendingPost } from "../board/board.ts";
import { HUMAN } from "../contract/index.ts";
import { formatPost, formatSummary } from "./format.ts";
import type { UserMessage } from "./input.ts";

const MAX_PENDING_POSTS = 20;

export interface Receiver {
  send(message: UserMessage): Promise<boolean>;
}

export class Delivery {
  readonly #board: Board;
  readonly #onError: (error: unknown) => void;
  readonly #receivers = new Map<string, Receiver>();
  readonly #busy = new Set<Receiver>();

  constructor(board: Board, onError: (error: unknown) => void) {
    this.#board = board;
    this.#onError = onError;
    board.subscribe((recipients) => {
      for (const agent of recipients) {
        this.#deliverTo(agent);
      }
    });
  }

  attach(agent: string, receiver: Receiver): void {
    this.#receivers.set(agent, receiver);
    this.#deliverTo(agent);
  }

  detach(agent: string): void {
    this.#receivers.delete(agent);
  }

  #deliverTo(agent: string): void {
    const receiver = this.#receivers.get(agent);
    if (receiver === undefined || this.#busy.has(receiver)) {
      return;
    }
    this.#deliverPending(agent, receiver).catch(this.#onError);
  }

  async #deliverPending(agent: string, receiver: Receiver): Promise<void> {
    this.#busy.add(receiver);
    try {
      await this.#deliverUntilCaughtUp(agent, receiver);
    } finally {
      this.#busy.delete(receiver);
    }
  }

  async #deliverUntilCaughtUp(agent: string, receiver: Receiver): Promise<void> {
    while (this.#receivers.get(agent) === receiver) {
      const pending = this.#board.pendingPosts(agent);
      const [next] = pending;
      if (next === undefined) {
        return;
      }
      const delivered =
        pending.length > MAX_PENDING_POSTS
          ? await this.#deliverSummary(agent, receiver, pending)
          : await this.#deliverPost(agent, receiver, next);
      if (!delivered) {
        return;
      }
    }
  }

  async #deliverPost(agent: string, receiver: Receiver, pending: PendingPost): Promise<boolean> {
    const { post, room } = pending;
    const delivered = await receiver.send(formatPost(post, room));
    if (delivered) {
      this.#board.moveCursor(agent, post.seq);
    }
    return delivered;
  }

  async #deliverSummary(
    agent: string,
    receiver: Receiver,
    pending: PendingPost[],
  ): Promise<boolean> {
    const mustArrive = ({ post, room }: PendingPost): boolean =>
      post.author === HUMAN || (room.kind === "channel" && post.to.includes(agent));
    const summarized = pending.filter((entry) => !mustArrive(entry)).map(({ post }) => post);
    if (summarized.length > 0 && !(await receiver.send(formatSummary(summarized)))) {
      return false;
    }
    for (const entry of pending.filter(mustArrive)) {
      if (!(await this.#deliverPost(agent, receiver, entry))) {
        return false;
      }
    }
    this.#board.moveCursor(agent, pending.at(-1)?.post.seq ?? 0);
    return true;
  }
}
