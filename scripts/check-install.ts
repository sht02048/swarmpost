import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

import { COMMANDS } from "../src/cli/commands.ts";

function checkInstall(tarball: string): void {
  const { version } = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")));
  const prefix = mkdtempSync(join(tmpdir(), "swarmpost-install-"));
  const swarmpost = (option: string) =>
    execFileSync(join(prefix, "bin/swarmpost"), [option], { cwd: prefix, encoding: "utf8" });
  try {
    execFileSync("npm", ["install", "--global", "--prefix", prefix, resolve(tarball)], {
      cwd: prefix,
      stdio: "inherit",
    });
    const installed = swarmpost("--version").trim();
    if (installed !== version) {
      throw new Error(`swarmpost --version printed ${installed}, not ${version}.`);
    }
    const help = swarmpost("--help");
    const missing = [...COMMANDS.keys()].filter((name) => !help.includes(`\n  ${name} `));
    if (missing.length > 0) {
      throw new Error(`swarmpost --help does not list ${missing.join(", ")}.`);
    }
    console.log(`swarmpost ${installed} installs and lists ${COMMANDS.size} commands.`);
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
}

const tarball = process.argv[2];
if (tarball === undefined) {
  console.error("Usage: check-install.ts <tarball>");
  process.exitCode = 2;
} else {
  checkInstall(tarball);
}
