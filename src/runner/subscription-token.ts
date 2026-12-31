import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { secretsDirectory } from "../team/config.ts";
import { OperatorError } from "../team/operator-error.ts";

const OTHERS_CAN_ACCESS = 0o077;

export function readSubscriptionToken(): string | undefined {
  const path = join(secretsDirectory(), "claude-oauth-token");
  const stats = statSync(path, { throwIfNoEntry: false });
  if (stats === undefined) {
    return undefined;
  }
  if ((stats.mode & OTHERS_CAN_ACCESS) !== 0) {
    throw new OperatorError(`${path} must be readable only by you. Run: chmod 600 ${path}`);
  }
  const token = readFileSync(path, "utf8").trim();
  if (token === "") {
    throw new OperatorError(`${path} is empty.`);
  }
  return token;
}
