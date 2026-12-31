import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface OversizedFile {
  path: string;
  tokens: number;
}

const MAX_TOKENS = 5_000;
const BYTES_PER_TOKEN = 4;
const CODE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const EXCLUDED_DIRECTORIES = new Set(["dist", "generated", "vendor"]);
const EXCLUDED_NAME = /\.gen\.|\.d\.[cm]?ts$/;

function isChecked(path: string): boolean {
  const name = basename(path);
  return (
    CODE_EXTENSIONS.has(extname(name)) &&
    !EXCLUDED_NAME.test(name) &&
    !path
      .split("/")
      .slice(0, -1)
      .some((directory) => EXCLUDED_DIRECTORIES.has(directory))
  );
}

function listGitFiles(root: string): string[] {
  const output = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    { cwd: root, encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY },
  );
  return output.split("\0").filter((path) => path !== "");
}

function isRegularFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

export function findOversizedFiles(root: string): OversizedFile[] {
  return listGitFiles(root)
    .filter((path) => isChecked(path) && isRegularFile(join(root, path)))
    .map((path) => ({
      path,
      tokens: Math.ceil(readFileSync(join(root, path)).length / BYTES_PER_TOKEN),
    }))
    .filter(({ tokens }) => tokens > MAX_TOKENS)
    .toSorted((a, b) => b.tokens - a.tokens);
}

const formatCount = (value: number): string => value.toLocaleString("en-US");

export function formatFailure(files: OversizedFile[]): string {
  return [
    `These files are over the ${formatCount(MAX_TOKENS)} token limit (bytes / ${BYTES_PER_TOKEN}):`,
    "",
    ...files.map(({ path, tokens }) => `  ${path}: ${formatCount(tokens)} tokens`),
    "",
    "Split by responsibility:",
    "- Give each file one responsibility.",
    "- Split a large test into one file per scenario and a shared harness.",
    "- Do not create files that only forward to another file.",
    "- Do not delete code or pack several lines into one to get under the limit.",
  ].join("\n");
}

function main(): void {
  const oversized = findOversizedFiles(resolve(import.meta.dirname, ".."));
  if (oversized.length === 0) {
    console.log(`Every code file is within ${formatCount(MAX_TOKENS)} tokens.`);
    return;
  }
  console.error(formatFailure(oversized));
  process.exitCode = 1;
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  realpathSync(entryPoint) === realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}
