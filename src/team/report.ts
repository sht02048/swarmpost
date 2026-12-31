import { existsSync, readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";

import { readBoard } from "../board/tables.ts";
import { type Post, type Report, reportSchema, SUPERVISOR } from "../contract/index.ts";
import type { AgentRecord } from "./database.ts";
import type { TeamFolder } from "./folder.ts";
import { readPlan } from "./plan.ts";
import { toOneLine } from "./soul.ts";

const LAST_POSTS = 5;
const MAX_POST_LENGTH = 300;
const STATUS_TEXT = { done: "Done", partial: "Partly done", not_done: "Not done" };

const list = (lines: string[]): string =>
  lines.length === 0 ? "None." : lines.map((line) => `- ${toOneLine(line)}`).join("\n");

export function formatReport(team: string, report: Report): string {
  const items = report.items.map(
    ({ spec, status, note }) =>
      `**${STATUS_TEXT[status]}:** ${spec}${note === undefined ? "" : ` (${note})`}`,
  );
  return [
    `# Report of team ${team}`,
    report.summary,
    "## Spec items",
    list(items),
    "## Different from the spec, or interpreted",
    list(report.deviations),
    "## Pull requests",
    list(report.prs),
  ].join("\n\n");
}

function describeAgent({ name, state, lastActivityAt }: AgentRecord): string {
  return `${name} (${state}): last active ${lastActivityAt ?? "never"}`;
}

function describePost({ seq, room, author, body }: Post): string {
  const text = toOneLine(body);
  const shown = text.length > MAX_POST_LENGTH ? `${text.slice(0, MAX_POST_LENGTH - 1)}…` : text;
  return `${seq} ${room} ${author}: ${shown}`;
}

export async function createDefaultReport(
  team: TeamFolder,
  agents: AgentRecord[],
  reason: string,
): Promise<Report> {
  const { items, interpretations } = await readPlan(team.plan);
  const posts = (readBoard(team.database, 0)?.posts ?? [])
    .filter(({ author }) => author !== SUPERVISOR)
    .slice(-LAST_POSTS);
  const source =
    items.length === 0
      ? "PLAN.md has no tasks that swarmpost can read."
      : "The items are the tasks in PLAN.md, with the state that they had there.";
  return {
    summary: [
      `The team ended without a report from lead: ${reason}. ${source}`,
      `Agents:\n\n${list(agents.map(describeAgent))}`,
      `Last posts:\n\n${list(posts.map(describePost))}`,
    ].join("\n\n"),
    items: items.map(({ spec, status, note }) => ({ spec, status, note })),
    deviations: interpretations,
    prs: [],
  };
}

export function addPullRequests(report: Report, opened: string[]): Report {
  return { ...report, prs: [...new Set([...report.prs, ...opened])] };
}

async function replaceFile(path: string, text: string): Promise<void> {
  const draft = `${path}.draft`;
  await writeFile(draft, text, { mode: 0o600 });
  await rename(draft, path);
}

export async function saveReport(team: TeamFolder, name: string, report: Report): Promise<void> {
  await replaceFile(team.reportText, `${formatReport(name, report)}\n`);
  await replaceFile(team.report, `${JSON.stringify(report, null, 2)}\n`);
}

export function readReport(team: TeamFolder): Report | undefined {
  return existsSync(team.report)
    ? reportSchema.parse(JSON.parse(readFileSync(team.report, "utf8")))
    : undefined;
}
