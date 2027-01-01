import { describe, expect, it } from "vitest";

import { teamLimitsSchema, versionOutputSchema } from "./index.ts";

describe("versionOutputSchema", () => {
  it("accepts the version output of protocol 1", () => {
    const output = { protocol: 1, version: "1.2.3" };

    expect(versionOutputSchema.parse(output)).toEqual(output);
  });

  it.each([
    ["another protocol", { protocol: 2, version: "1.2.3" }],
    ["no protocol", { version: "1.2.3" }],
    ["no version", { protocol: 1 }],
  ])("rejects output with %s", (_, output) => {
    expect(versionOutputSchema.safeParse(output).success).toBe(false);
  });
});

describe("teamLimitsSchema", () => {
  const limits = { maxAgents: 8, maxTotal: 16, hours: null, idleMinutes: 0.5 };

  it("accepts the limits of a team with its idle minutes", () => {
    expect(teamLimitsSchema.parse(limits)).toEqual(limits);
  });

  it.each([0, -1, null, undefined])("rejects %s idle minutes", (idleMinutes) => {
    expect(teamLimitsSchema.safeParse({ ...limits, idleMinutes }).success).toBe(false);
  });
});
