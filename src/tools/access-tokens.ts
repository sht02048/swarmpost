import { createHash, randomBytes } from "node:crypto";

const TOKEN_BYTES = 32;
const BEARER = /^Bearer (\S+)$/i;

const digest = (token: string): string => createHash("sha256").update(token).digest("hex");

export class AccessTokens {
  readonly #owners = new Map<string, string>();

  issue(owner: string): string {
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    this.#owners.set(digest(token), owner);
    return token;
  }

  revoke(owner: string): void {
    for (const [key, name] of this.#owners) {
      if (name === owner) {
        this.#owners.delete(key);
      }
    }
  }

  findOwner(authorization: string | undefined): string | undefined {
    const token = BEARER.exec(authorization ?? "")?.[1];
    return token === undefined ? undefined : this.#owners.get(digest(token));
  }
}
