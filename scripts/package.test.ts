import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

const ROOT = resolve(import.meta.dirname, "..");

let directory: string;
let checkout: string;
let files: string[];

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "swarmpost-package-"));
  checkout = join(directory, "checkout");
  const sources = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    { cwd: ROOT, encoding: "utf8" },
  ).split("\0");
  for (const path of sources.filter((source) => source !== "")) {
    cpSync(join(ROOT, path), join(checkout, path));
  }
  symlinkSync(join(ROOT, "node_modules"), join(checkout, "node_modules"));
  execFileSync("git", ["init", "--quiet"], { cwd: checkout });
  execFileSync("npm", ["pack", "--pack-destination", directory], {
    cwd: checkout,
    stdio: "pipe",
  });
  const { version } = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")));
  files = execFileSync("tar", ["-tzf", join(directory, `swarmpost-${version}.tgz`)], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((path) => path.replace(/^package\//, ""));
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("the npm package", () => {
  it("has only the build, the prompts, and the files that npm always adds", () => {
    expect(new Set(files.map((path) => path.split("/")[0]))).toEqual(
      new Set(["LICENSE", "README.md", "dist", "package.json", "prompts"]),
    );
  });

  it("has no tests and no TypeScript source", () => {
    expect(files.filter((path) => /\.test\.|(?<!\.d)\.ts$/.test(path))).toEqual([]);
  });

  it("has every prompt", () => {
    const prompts = execFileSync("git", ["ls-files", "prompts"], { cwd: ROOT, encoding: "utf8" });

    expect(files).toEqual(expect.arrayContaining(prompts.trim().split("\n")));
  });

  it("is built when it is packed, with the command and the contract that package.json names", () => {
    expect(files).toEqual(
      expect.arrayContaining([
        "dist/cli/main.js",
        "dist/contract/index.js",
        "dist/contract/index.d.ts",
      ]),
    );
    expect(readFileSync(join(checkout, "dist/cli/main.js"), "utf8")).toMatch(
      /^#!\/usr\/bin\/env node\n/,
    );
  });

  it("is built with an executable command, so that a linked checkout still runs", () => {
    expect(() => accessSync(join(checkout, "dist/cli/main.js"), constants.X_OK)).not.toThrow();
  });
});
