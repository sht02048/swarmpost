import { setTimeout as delay } from "node:timers/promises";

export const SECOND_MS = 1_000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;

export async function waitUntil(time: number, signal: AbortSignal): Promise<void> {
  for (let left = time - Date.now(); left > 0; left = time - Date.now()) {
    await delay(Math.min(left, MINUTE_MS), undefined, { signal });
  }
}

export async function waitAtMost(
  ms: number,
  event: Promise<unknown>,
  signal: AbortSignal,
): Promise<void> {
  const settled = new AbortController();
  const timeout = waitUntil(Date.now() + ms, AbortSignal.any([signal, settled.signal]));
  try {
    await Promise.race([event, timeout]);
  } finally {
    settled.abort();
  }
}
