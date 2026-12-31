import { execFileSync } from "node:child_process";

import { BRANCHES, ORIGINAL_BRANCHES } from "./repository.ts";
import { findSecrets } from "./secrets.ts";

const CONFLICT_MARKER = /^(?:<{7} .*|>{7} .*|={7})\r?$/gm;
const NOTHING = /^0+$/;
const SUBMODULE = "160000";
const BYTES_PER_MB = 1024 * 1024;
const NEWLINE = 0x0a;

export interface RefUpdate {
  before: string;
  after: string;
  ref: string;
}

interface Change {
  path: string;
  blob: string;
  parents: string[];
}

function git(args: string[], input = ""): Buffer {
  return execFileSync("git", args, { input, maxBuffer: Number.POSITIVE_INFINITY });
}

function readLines(args: string[], input?: string): string[] {
  return git(args, input)
    .toString("utf8")
    .split("\n")
    .filter((line) => line !== "");
}

function succeeds(args: string[]): boolean {
  try {
    execFileSync("git", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function readChange(line: string): Change[] {
  const [description = "", ...paths] = line.split("\t");
  const fields = description.replace(/^:+/, "").split(" ");
  const count = (fields.length - 1) / 2;
  const versions = fields
    .slice(count, 2 * count)
    .map((blob, index) => ({ blob, mode: fields[index] }));
  const isFile = ({ blob, mode }: { blob: string; mode: string | undefined }): boolean =>
    mode !== SUBMODULE && !NOTHING.test(blob);
  const current = versions.at(-1);
  const path = paths.at(-1);
  if (current === undefined || path === undefined || !isFile(current)) {
    return [];
  }
  const parents = versions.slice(0, -1).filter(isFile);
  return [{ path, blob: current.blob, parents: parents.map(({ blob }) => blob) }];
}

function readChanges(commit: string): Change[] {
  return readLines([
    "-c",
    "core.quotePath=false",
    "diff-tree",
    "--root",
    "--no-commit-id",
    "--raw",
    "-r",
    "-c",
    "-M",
    commit,
  ]).flatMap(readChange);
}

function readSizes(blobs: Set<string>): Map<string, number> {
  const format = "--batch-check=%(objectname) %(objectsize)";
  return new Map(
    readLines(["cat-file", format], [...blobs, ""].join("\n")).map((line) => {
      const [blob = "", size] = line.split(" ");
      return [blob, Number(size)];
    }),
  );
}

function readTexts(blobs: string[]): Map<string, string> {
  const output = git(["cat-file", "--batch"], [...blobs, ""].join("\n"));
  const texts = new Map<string, string>();
  for (let start = 0; start < output.length;) {
    const end = output.indexOf(NEWLINE, start);
    const [blob = "", , size] = output.toString("latin1", start, end).split(" ");
    const next = end + 1 + Number(size);
    texts.set(blob, output.toString("latin1", end + 1, next));
    start = next + 1;
  }
  return texts;
}

const lineAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;

function checkText(text: string, parents: string[]): string[] {
  const isKnown = (part: string): boolean => parents.some((parent) => parent.includes(part));
  const knownMarkers = new Set(parents.flatMap((parent) => parent.match(CONFLICT_MARKER) ?? []));
  const markers = text.includes("\0") ? [] : [...text.matchAll(CONFLICT_MARKER)];
  return [
    ...markers
      .filter(([marker]) => !knownMarkers.has(marker))
      .slice(0, 1)
      .map(({ index }) => `line ${lineAt(text, index)} is a conflict marker`),
    ...findSecrets(text, isKnown).map(
      ({ kind, index }) => `line ${lineAt(text, index)} looks like ${kind}`,
    ),
  ];
}

function checkCommit(commit: string, maxFileBytes: number): string[] {
  const where = `commit ${commit.slice(0, 10)}`;
  const message = git(["cat-file", "commit", commit]).toString("latin1");
  const changes = readChanges(commit);
  const sizes = readSizes(new Set(changes.flatMap(({ blob, parents }) => [blob, ...parents])));
  const isSmall = (blob: string): boolean => (sizes.get(blob) ?? 0) <= maxFileBytes;
  const texts = readTexts([...sizes.keys()].filter(isSmall));
  return [
    ...findSecrets(message, () => false).map(
      ({ kind }) => `${where}: the commit message has what looks like ${kind}`,
    ),
    ...changes.flatMap(({ path, blob, parents }) => {
      const text = texts.get(blob);
      if (text === undefined) {
        const size = ((sizes.get(blob) ?? 0) / BYTES_PER_MB).toFixed(1);
        const limit = maxFileBytes / BYTES_PER_MB;
        return [`${path} in ${where}: the file has ${size} MB, and the limit is ${limit} MB`];
      }
      const known = parents.flatMap((parent) => texts.get(parent) ?? []);
      return checkText(text, known).map((problem) => `${path} in ${where}: ${problem}`);
    }),
  ];
}

function checkRef({ before, after, ref }: RefUpdate): string | undefined {
  if (!ref.startsWith(BRANCHES)) {
    return `${ref}: only branches can be pushed`;
  }
  const branch = ref.slice(BRANCHES.length);
  if (succeeds(["show-ref", "--verify", "--quiet", `${ORIGINAL_BRANCHES}${branch}`])) {
    return `${branch}: this branch belongs to the original repository, so the team does not change it. Push to a branch of the team`;
  }
  if (NOTHING.test(after)) {
    return `${branch}: a branch cannot be deleted`;
  }
  if (!NOTHING.test(before) && !succeeds(["merge-base", "--is-ancestor", before, after])) {
    return `${branch}: this is a force push, and it would drop commits that others have. Run git pull --rebase origin ${branch}, then push again`;
  }
  return undefined;
}

export function checkPush(updates: RefUpdate[], maxFileBytes: number): string[] {
  const refused = updates.flatMap((update) => checkRef(update) ?? []);
  if (refused.length > 0) {
    return refused;
  }
  const tips = updates.map(({ after }) => after);
  return readLines(["rev-list", "--reverse", ...tips, "--not", "--all"]).flatMap((commit) =>
    checkCommit(commit, maxFileBytes),
  );
}
