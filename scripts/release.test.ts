import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Dev", "-c", "user.email=dev@example.com", ...args], {
    cwd: root,
    encoding: "utf8",
  }).trim();

const manifest = (version: string) =>
  `{\n  "name": "acme",\n  "version": "${version}",\n  "engines": {\n    "node": ">=24"\n  }\n}\n`;

const writeManifest = (version: string) =>
  writeFileSync(join(root, "package.json"), manifest(version));

const readManifest = () => readFileSync(join(root, "package.json"), "utf8");

function commit(version: string): string {
  writeManifest(version);
  git("add", "package.json");
  git("commit", "--quiet", "--allow-empty", "--message", `Set ${version}`);
  return git("rev-parse", "HEAD");
}

function release(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "release.ts"), ...args],
    { cwd: root, encoding: "utf8" },
  );
  return { status, stdout, stderr };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-"));
  git("init", "--quiet");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("check-tag", () => {
  it("accepts the tag of the version in package.json", () => {
    writeManifest("0.1.0");

    expect(release("check-tag", "v0.1.0").status).toBe(0);
  });

  it.each(["v0.2.0", "0.1.0", "v0.1.0-rc.1", "v0.1"])("fails for %s", (tag) => {
    writeManifest("0.1.0");

    const { status, stderr } = release("check-tag", tag);

    expect(status).toBe(1);
    expect(stderr).toContain(tag);
    expect(stderr).toContain("0.1.0");
  });
});

describe("bump", () => {
  it.each(["0.1.1", "0.2.0", "1.0.0", "0.1.10"])("changes only the version, to %s", (version) => {
    writeManifest("0.1.0");

    expect(release("bump", version).status).toBe(0);
    expect(readManifest()).toBe(manifest(version));
  });

  it.each(["0.1.9", "0.1.2", "v0.2.0", "0.2", "0.2.0-rc.1", "minor", "01.0.0"])(
    "refuses %s after 0.1.9",
    (version) => {
      writeManifest("0.1.9");

      const { status, stderr } = release("bump", version);

      expect(status).toBe(1);
      expect(stderr).toContain(version);
      expect(readManifest()).toBe(manifest("0.1.9"));
    },
  );
});

describe("tag-since", () => {
  it("prints the tag when the version went up since the commit", () => {
    const before = commit("0.1.9");
    commit("0.1.10");

    expect(release("tag-since", before)).toEqual({ status: 0, stdout: "v0.1.10\n", stderr: "" });
  });

  it.each(["0.1.9", "0.1.8"])("prints nothing when the version goes from 0.1.9 to %s", (after) => {
    const before = commit("0.1.9");
    commit(after);

    expect(release("tag-since", before)).toEqual({ status: 0, stdout: "", stderr: "" });
  });

  it("fails when the commit is unknown", () => {
    commit("0.1.0");

    expect(release("tag-since", "0".repeat(40)).status).not.toBe(0);
  });
});

describe("usage", () => {
  it.each([[[]], [["bump"]], [["dance", "0.1.0"]], [["bump", "0.1.0", "0.2.0"]]])(
    "fails for %j",
    (args) => {
      const { status, stderr } = release(...args);

      expect(status).toBe(2);
      expect(stderr).toContain("Usage:");
    },
  );
});
