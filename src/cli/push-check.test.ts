import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Operator } from "../../test/operator.ts";
import { cloneOf, createOriginal, type GitFolder, hubOf, startOn } from "../../test/repository.ts";

const BRANCH = "swarm/hello";
const FIVE_MB = 5 * 1024 * 1024;
const TITLE = "Heading\n=======\n";
const PRIVATE_KEY = ["-----BEGIN OPENSSH", "PRIVATE KEY-----"].join(" ");

describe("the hub", () => {
  let operator: Operator;
  let clone: GitFolder;
  let hub: GitFolder;

  beforeAll(async () => {
    operator = new Operator();
    const files = { "README.md": TITLE, "fixture.pem": `${PRIVATE_KEY}\n` };
    const original = await createOriginal(operator, files);
    writeFileSync(
      join(operator.home, ".gitconfig"),
      "[core]\n\thooksPath = /nowhere\n[clone]\n\tdefaultRemoteName = other\n[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = false\n",
    );
    await startOn(operator, original);
    clone = cloneOf(operator, "lead");
    hub = hubOf(operator);
  });

  afterAll(() => operator[Symbol.asyncDispose]());

  beforeEach(async () => {
    await clone.read("merge", "--abort").catch(() => "");
    await clone.read("switch", "--quiet", "--force", BRANCH);
    await clone.read("reset", "--quiet", "--hard", `origin/${BRANCH}`);
  });

  async function readRefusal(...push: string[]): Promise<string> {
    const before = await hub.read("for-each-ref");
    const target = push.length === 0 ? ["origin", BRANCH] : push;
    const { status, stderr } = await clone.run("push", ...target);
    if (status === 0 || (await hub.read("for-each-ref")) !== before) {
      throw new Error("The hub took the push");
    }
    return stderr;
  }

  it("takes a normal commit", async () => {
    const commit = await clone.commit({ "src/hello.txt": "hello\n" });

    expect((await clone.run("push", "origin", BRANCH)).status).toBe(0);

    expect(await hub.read("rev-parse", BRANCH)).toBe(commit);
  });

  it.each(["<<<<<<< HEAD", "=======", ">>>>>>> theirs", "=======\r"])(
    "refuses the conflict marker %j and says where it is",
    async (marker) => {
      await clone.commit({ "src/a b.txt": `one\n${marker}\ntwo\n` });

      expect(await readRefusal()).toContain("line 2 is a conflict marker");
      expect(await readRefusal()).toContain("src/a b.txt in commit");
    },
  );

  it("refuses a marker that a merge commit left", async () => {
    await clone.read("switch", "--quiet", "--create", "side");
    await clone.commit({ "README.md": "side\n" });
    await clone.read("switch", "--quiet", BRANCH);
    await clone.commit({ "README.md": "main\n" });
    expect((await clone.run("merge", "side")).status).not.toBe(0);
    await clone.commit({}, "Merge side");

    expect(await readRefusal()).toContain("README.md in commit");
  });

  it("takes text that only looks like a marker, and one that was there before", async () => {
    await clone.commit({ "a.txt": "a ======= b\n========\n<<<<<<<\n", "README.md": `${TITLE}\n` });
    await clone.read("mv", "fixture.pem", "moved.pem");
    await clone.commit({});

    expect((await clone.run("push", "origin", BRANCH)).status).toBe(0);
  });

  it("refuses a file over 5 MB and takes one of 5 MB", async () => {
    await clone.commit({ "big.bin": "x".repeat(FIVE_MB + 1) });
    expect(await readRefusal()).toContain("the limit is 5 MB");

    await clone.read("reset", "--quiet", "--hard", `origin/${BRANCH}`);
    await clone.commit({ "big.bin": "x".repeat(FIVE_MB) });
    expect((await clone.run("push", "origin", BRANCH)).status).toBe(0);
  });

  it.each([
    ["a private key", PRIVATE_KEY],
    ["a GitHub token", `ghp_${"a1".repeat(18)}`],
    ["a GitHub token", `github_pat_${"a1".repeat(20)}`],
    ["an Anthropic key", `sk-ant-${"a1-".repeat(12)}`],
    ["an AWS access key", `AKIA${"A1".repeat(8)}`],
    ["a GitHub token", `"a\\nghp_${"a1".repeat(18)}"`],
    ["an AWS access key", `"a\\nAKIA${"A1".repeat(8)}"`],
  ])("refuses %s without repeating it, even when a later commit removes it", async (kind, text) => {
    await clone.commit({ "config.txt": `first\nkey = ${text}\n` });
    await clone.commit({ "config.txt": "first\n" });

    expect(await readRefusal()).toContain(`line 2 looks like ${kind}`);
    expect((await clone.run("push", "origin", BRANCH)).stderr).not.toContain(text);
  });

  it("refuses a secret in a commit message", async () => {
    await clone.commit({ "a2.txt": "a\n" }, `Use ghp_${"a1".repeat(18)}`);

    expect(await readRefusal()).toContain("the commit message has what looks like a GitHub token");
  });

  it("refuses a force push", async () => {
    await clone.commit({ "kept.txt": "kept\n" });
    await clone.read("push", "origin", BRANCH);
    await clone.read("reset", "--quiet", "--hard", "HEAD~1");
    await clone.commit({ "other.txt": "other\n" });

    expect(await readRefusal("--force", "origin", BRANCH)).toContain("this is a force push");
    await clone.read("fetch", "--quiet", "origin");
  });

  it("refuses to delete a branch", async () => {
    expect(await readRefusal("origin", "--delete", BRANCH)).toContain("a branch cannot be deleted");
  });

  it.each(["main", "release"])("refuses to change %s of the original", async (branch) => {
    await clone.commit({ "new.txt": `${branch}\n` });

    expect(await readRefusal("origin", `HEAD:${branch}`)).toContain(
      "belongs to the original repository",
    );
  });

  it("refuses a tag", async () => {
    expect(await readRefusal("origin", "HEAD:refs/tags/v1")).toContain(
      "only branches can be pushed",
    );
  });
});

describe("maxFileMegabytes", () => {
  it("sets the largest file that the hub takes", async () => {
    await using operator = new Operator();
    operator.writeConfig("maxFileMegabytes = 0.5");
    await startOn(operator, await createOriginal(operator));
    const clone = cloneOf(operator, "lead");
    await clone.commit({ "big.bin": "x".repeat(1024 * 1024) });

    const { stderr } = await clone.run("push", "origin", BRANCH);

    expect(stderr).toContain("the file has 1.0 MB, and the limit is 0.5 MB");
  });
});
