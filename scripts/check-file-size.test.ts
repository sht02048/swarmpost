import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findOversizedFiles, formatFailure } from "./check-file-size.ts";

const AT_LIMIT = "a".repeat(20_000);
const OVER_LIMIT = "a".repeat(20_001);

let root: string;

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });

function write(path: string, content: string): void {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-file-size-"));
  git("init", "--quiet");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the limit", () => {
  it("accepts a file of exactly 5,000 tokens", () => {
    write("src/a.ts", AT_LIMIT);

    expect(findOversizedFiles(root)).toEqual([]);
  });

  it("rejects a file one byte over, rounding its tokens up", () => {
    write("src/a.ts", OVER_LIMIT);

    expect(findOversizedFiles(root)).toEqual([{ path: "src/a.ts", tokens: 5_001 }]);
  });

  it("counts bytes, not characters", () => {
    write("src/a.ts", "é".repeat(10_001));

    expect(findOversizedFiles(root)).toEqual([{ path: "src/a.ts", tokens: 5_001 }]);
  });
});

describe("the failure message", () => {
  it("names each file with its token count and says to split by responsibility", () => {
    write("src/a.ts", OVER_LIMIT);

    const message = formatFailure(findOversizedFiles(root));

    expect(message).toContain("src/a.ts: 5,001 tokens");
    expect(message).toContain("Split by responsibility");
  });
});

describe("the checked files", () => {
  it.each([
    "src/a.ts",
    "src/a.mts",
    "src/a.cts",
    "src/a.js",
    "src/a.mjs",
    "src/a.cjs",
    "src/a.test.ts",
    "src/distance/a.ts",
    "src/regenerated/a.ts",
  ])("checks %s", (path) => {
    write(path, OVER_LIMIT);

    expect(findOversizedFiles(root)).toHaveLength(1);
  });

  it.each([
    "dist/a.js",
    "src/dist/a.js",
    "vendor/a.js",
    "src/generated/a.ts",
    "src/a.gen.ts",
    "src/a.d.ts",
    "docs/a.md",
  ])("skips %s", (path) => {
    write(path, OVER_LIMIT);

    expect(findOversizedFiles(root)).toEqual([]);
  });

  it("checks tracked and new files but not ignored or deleted ones", () => {
    write(".gitignore", "ignored.ts\n");
    write("ignored.ts", OVER_LIMIT);
    write("new.ts", OVER_LIMIT);
    write("tracked.ts", OVER_LIMIT);
    write("deleted.ts", OVER_LIMIT);
    git("add", "tracked.ts", "deleted.ts");
    rmSync(join(root, "deleted.ts"));

    expect(findOversizedFiles(root).map(({ path }) => path)).toEqual(["new.ts", "tracked.ts"]);
  });
});
