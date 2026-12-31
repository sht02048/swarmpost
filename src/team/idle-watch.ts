import { waitUntil } from "./timer.ts";

export class IdleWatch {
  readonly #idleMs: number;
  readonly #onIdle: () => void;
  readonly #onError: (error: unknown) => void;
  #timer: AbortController | undefined;
  #asked = false;

  constructor(idleMs: number, onIdle: () => void, onError: (error: unknown) => void) {
    this.#idleMs = idleMs;
    this.#onIdle = onIdle;
    this.#onError = onError;
  }

  noteWork(): void {
    this.#asked = false;
  }

  update(everyoneIsIdle: boolean): void {
    if (!everyoneIsIdle) {
      this.stop();
    } else if (this.#timer === undefined && !this.#asked) {
      this.#timer = new AbortController();
      this.#askLater(this.#timer.signal).catch(this.#onError);
    }
  }

  stop(): void {
    this.#timer?.abort();
    this.#timer = undefined;
  }

  async #askLater(signal: AbortSignal): Promise<void> {
    try {
      await waitUntil(Date.now() + this.#idleMs, signal);
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      throw error;
    }
    this.#asked = true;
    this.#onIdle();
  }
}
