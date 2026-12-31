import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const SQLITE_BUSY = 5;
const READERS_LEAVE_WITHIN_MS = 1_000;

const sqliteErrorSchema = z.object({ errcode: z.number() });

function isBusy(error: unknown): boolean {
  return sqliteErrorSchema.safeParse(error).data?.errcode === SQLITE_BUSY;
}

export const holdSupervisorLock = (path: string): Disposable | undefined =>
  holdLock(path, READERS_LEAVE_WITHIN_MS);

export function holdLock(path: string, timeout: number): Disposable | undefined {
  const lock = new DatabaseSync(path, { timeout });
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if (isBusy(error)) {
      return undefined;
    }
    throw error;
  }
  return { [Symbol.dispose]: () => lock.close() };
}

export function isSupervisorLockHeld(path: string): boolean {
  if (!existsSync(path)) {
    return false;
  }
  const lock = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  try {
    lock.exec("SELECT count(*) FROM sqlite_schema");
    return false;
  } catch (error) {
    if (isBusy(error)) {
      return true;
    }
    throw error;
  } finally {
    lock.close();
  }
}
