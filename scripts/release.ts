import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const MANIFEST = "package.json";
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const USAGE = [
  "Usage:",
  "  release.ts check-tag <tag>     Fail unless the tag is v<version in package.json>",
  "  release.ts bump <version>      Raise the version in package.json",
  "  release.ts tag-since <commit>  Print the tag to make if the version went up since the commit",
].join("\n");

const manifestSchema = z.object({
  version: z.string().regex(VERSION, "must look like 1.2.3"),
});

const versionIn = (manifest: string): string => manifestSchema.parse(JSON.parse(manifest)).version;

const readManifest = (): string => readFileSync(MANIFEST, "utf8");

function isHigher(version: string, than: string): boolean {
  const numbers = version.split(".").map(Number);
  const others = than.split(".").map(Number);
  const index = numbers.findIndex((number, position) => number !== others[position]);
  return (numbers[index] ?? 0) > (others[index] ?? 0);
}

function checkTag(tag: string): void {
  const version = versionIn(readManifest());
  if (tag !== `v${version}`) {
    throw new Error(`The tag ${tag} does not match version ${version} in ${MANIFEST}.`);
  }
}

function bump(version: string): void {
  const manifest = readManifest();
  const current = versionIn(manifest);
  if (!VERSION.test(version)) {
    throw new Error(`${version} is not a version like 1.2.3.`);
  }
  if (!isHigher(version, current)) {
    throw new Error(`${version} is not higher than the current version ${current}.`);
  }
  writeFileSync(
    MANIFEST,
    manifest.replace(`"version": "${current}"`, () => `"version": "${version}"`),
  );
}

function tagSince(commit: string): void {
  const before = versionIn(
    execFileSync("git", ["show", `${commit}:${MANIFEST}`], { encoding: "utf8" }),
  );
  const version = versionIn(readManifest());
  if (isHigher(version, before)) {
    console.log(`v${version}`);
  }
}

const COMMANDS = new Map([
  ["check-tag", checkTag],
  ["bump", bump],
  ["tag-since", tagSince],
]);

function main([name = "", value, ...rest]: string[]): void {
  const command = COMMANDS.get(name);
  if (command === undefined || value === undefined || rest.length > 0) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  try {
    command(value);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

main(process.argv.slice(2));
