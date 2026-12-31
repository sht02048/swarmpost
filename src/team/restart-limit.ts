export const MAX_RESTARTS = 3;

export class RestartLimit {
  readonly #windowMs: number;
  #restarts: number[] = [];

  constructor(windowMs: number) {
    this.#windowMs = windowMs;
  }

  allowOne(): boolean {
    const now = Date.now();
    this.#restarts = this.#restarts.filter((time) => now - time < this.#windowMs);
    if (this.#restarts.length >= MAX_RESTARTS) {
      return false;
    }
    this.#restarts.push(now);
    return true;
  }
}
