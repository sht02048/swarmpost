import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { BoardError } from "../board/board-error.ts";

function isInside(directory: string, path: string): boolean {
  const way = relative(directory, path);
  return way !== "" && way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path)).isFile();
}

async function resolveAttachment(directory: string, path: string): Promise<string> {
  const wanted = resolve(directory, path);
  const found = await realpath(wanted).catch(() => undefined);
  if (!isInside(directory, found ?? wanted)) {
    throw new BoardError(
      `You cannot attach ${path}: it is not in the shared attachments folder. Copy the file to ${directory} and attach the copy.`,
    );
  }
  if (found === undefined || !(await isFile(found))) {
    throw new BoardError(`You cannot attach ${path}: there is no such file.`);
  }
  return found;
}

export async function resolveAttachments(directory: string, paths: string[]): Promise<string[]> {
  const root = await realpath(directory);
  const files = await Promise.all(paths.map((path) => resolveAttachment(root, path)));
  return [...new Set(files)];
}
