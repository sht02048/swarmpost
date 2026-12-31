import type { Board, PlacedPost } from "../board/board.ts";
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
  readonly #unconfirmed = new Map<string, number>();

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
    this.#unconfirmed.delete(agent);
  }

  confirm(agent: string): void {
    const seq = this.#unconfirmed.get(agent);
    if (seq !== undefined) {
      this.#unconfirmed.delete(agent);
      this.#board.moveCursor(agent, seq);
    }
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
      let delivered = true;
      while (delivered && this.#receivers.get(agent) === receiver) {
        const pending = this.#board.pendingPosts(agent, this.#unconfirmed.get(agent));
        const [next] = pending;
        if (next === undefined) {
          return;
        }
        delivered =
          pending.length > MAX_PENDING_POSTS
            ? await this.#deliverSummary(agent, receiver, pending)
            : await this.#deliverPost(agent, receiver, next);
      }
    } finally {
      this.#busy.delete(receiver);
    }
  }

  async #deliverPost(agent: string, receiver: Receiver, pending: PlacedPost): Promise<boolean> {
    const { post, room } = pending;
    const delivered = await receiver.send(formatPost(post, room));
    if (delivered) {
      this.#markGiven(agent, receiver, post.seq);
    }
    return delivered;
  }

  async #deliverSummary(
    agent: string,
    receiver: Receiver,
    pending: PlacedPost[],
  ): Promise<boolean> {
    const mustArrive = ({ post, room }: PlacedPost): boolean =>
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
    this.#markGiven(agent, receiver, pending.at(-1)?.post.seq ?? 0);
    return true;
  }

  #markGiven(agent: string, receiver: Receiver, seq: number): void {
    if (this.#receivers.get(agent) === receiver) {
      this.#unconfirmed.set(agent, seq);
    }
  }
}
