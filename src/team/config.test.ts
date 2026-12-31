import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { loadConfig } from "./config.ts";

const home = mkdtempSync(join(tmpdir(), "swarmpost-config-"));

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("waits 60 seconds at a stop and 30 minutes before it asks an idle team, by default", () => {
  vi.stubEnv("XDG_CONFIG_HOME", home);

  expect(loadConfig()).toMatchObject({ stopGraceSeconds: 60, idleMinutes: 30 });
});
