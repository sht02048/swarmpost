import { lstat, readFile } from "node:fs/promises";

import type { ReportItem } from "../contract/index.ts";
import { hasErrorCode } from "./operator-error.ts";
import { toOneLine } from "./soul.ts";

export interface PlannedTask extends ReportItem {
  owner: string;
  state: string;
}

export interface Plan {
  items: PlannedTask[];
  interpretations: string[];
}

const EMPTY: Plan = { items: [], interpretations: [] };
const TABLE_RULE = /^[\s|:-]+$/;
const CELL_BORDER = /(?<!\\)\|/;
const CHECKBOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/;
const HEADING = /^(#+)\s+(.+)$/;
const INTERPRETATIONS = /^(?:\d+[.)]\s*)?interpretations\b/i;
const STATE_COLUMN = /^(?:state|status)$/i;
const OWNER_COLUMN = /^owner$/i;
const DECORATION = /[^\p{L}\s]/gu;
const DONE = /^(?:done|complete|completed|finished)$/i;
const PARTIAL = /^(?:partial|partly|partially)\b/i;

function readState(state: string): ReportItem["status"] {
  const words = toOneLine(state.replaceAll(DECORATION, " "));
  if (DONE.test(words)) {
    return "done";
  }
  return PARTIAL.test(words) ? "partial" : "not_done";
}

function readCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(CELL_BORDER)
    .map((cell) => cell.replaceAll("\\|", "|").trim());
}

function readRow(header: string[], line: string): PlannedTask[] {
  const cells = readCells(line);
  const valueOf = (column: RegExp): string =>
    cells[header.findIndex((name) => column.test(name))] ?? "";
  const spec = cells
    .filter((_, index) => {
      const name = header[index] ?? "";
      return !STATE_COLUMN.test(name) && !OWNER_COLUMN.test(name);
    })
    .filter((cell) => cell !== "")
    .join(" · ");
  if (spec === "") {
    return [];
  }
  const state = valueOf(STATE_COLUMN) || "empty";
  const owner = valueOf(OWNER_COLUMN);
  const note = [`State in PLAN.md: ${state}`, ...(owner === "" ? [] : [`owner: ${owner}`])];
  return [{ spec, status: readState(state), note: note.join(", "), owner, state }];
}

function readTable(lines: string[]): PlannedTask[] {
  const [first = "", ...rows] = lines;
  const header = readCells(first);
  return header.some((name) => STATE_COLUMN.test(name))
    ? rows.filter((line) => !TABLE_RULE.test(line)).flatMap((line) => readRow(header, line))
    : [];
}

function readTables(lines: string[]): PlannedTask[] {
  const items: PlannedTask[] = [];
  let table: string[] = [];
  for (const line of [...lines, ""]) {
    if (line.trimStart().startsWith("|")) {
      table.push(line);
    } else {
      items.push(...readTable(table));
      table = [];
    }
  }
  return items;
}

function readCheckboxes(lines: string[]): PlannedTask[] {
  return lines.flatMap((line): PlannedTask[] => {
    const [, mark, text] = CHECKBOX.exec(line) ?? [];
    if (text === undefined) {
      return [];
    }
    const task = { spec: text.trim(), owner: "" };
    return mark === " "
      ? [{ ...task, status: "not_done", state: "open", note: "Not checked off in PLAN.md" }]
      : [{ ...task, status: "done", state: "done", note: "Checked off in PLAN.md" }];
  });
}

function readInterpretations(lines: string[]): string[] {
  const entries: string[] = [];
  let sectionLevel: number | undefined;
  let continues = false;
  for (const line of lines) {
    const [, marks = "", title = ""] = HEADING.exec(line) ?? [];
    if (marks !== "") {
      if (sectionLevel === undefined || marks.length <= sectionLevel) {
        sectionLevel = INTERPRETATIONS.test(title) ? marks.length : undefined;
      }
      continues = false;
    } else if (sectionLevel !== undefined && line.trim() !== "") {
      const item = LIST_ITEM.exec(line)?.[1];
      if (item === undefined && continues) {
        entries.push(`${entries.pop() ?? ""} ${line.trim()}`);
      } else {
        entries.push((item ?? line).trim());
      }
      continues = true;
    } else {
      continues = false;
    }
  }
  return entries;
}

export async function readPlan(path: string): Promise<Plan> {
  try {
    if (!(await lstat(path)).isFile()) {
      return EMPTY;
    }
    const lines = (await readFile(path, "utf8")).split(/\r?\n/);
    return {
      items: [...readTables(lines), ...readCheckboxes(lines)],
      interpretations: readInterpretations(lines),
    };
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) {
      console.error("Could not read PLAN.md:", error);
    }
    return EMPTY;
  }
}
