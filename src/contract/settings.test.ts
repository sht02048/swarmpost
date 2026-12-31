import { describe, expect, it } from "vitest";

import { allowedDomainSchema } from "./index.ts";

describe("allowedDomainSchema", () => {
  it.each(["example.com", "*.example.com", "example.com:443", "files.example.co.kr"])(
    "accepts %s",
    (domain) => {
      expect(allowedDomainSchema.safeParse(domain).success).toBe(true);
    },
  );

  it.each([
    "localhost",
    "localhost:3000",
    "app.localhost",
    "LOCALHOST",
    "127.0.0.1",
    "127.0.0.1:8080",
    "[::1]",
    "0.0.0.0",
    "*",
    "https://example.com",
    "example.*",
  ])("rejects %s", (domain) => {
    expect(allowedDomainSchema.safeParse(domain).success).toBe(false);
  });
});
