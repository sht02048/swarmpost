import type { AgentStatus, ChatOutput, ListOutput, Post, StatusOutput } from "../contract/index.ts";
import { formatReport } from "../team/report.ts";

const NONE = "-";
const MAX_SOUL_WIDTH = 60;
const TERMINAL_CONTROLS = /[^\P{Cc}\n\t]/gu;

function alignColumns(rows: string[][]): string {
  const widths = rows.reduce<number[]>(
    (widest, row) => row.map((cell, index) => Math.max(cell.length, widest[index] ?? 0)),
    [],
  );
  return rows
    .map((row) =>
      row
        .map((cell, index) => cell.padEnd(widths[index] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

const clean = (text: string): string => text.replaceAll(TERMINAL_CONTROLS, "");

function shorten(text: string): string {
  return text.length > MAX_SOUL_WIDTH ? `${text.slice(0, MAX_SOUL_WIDTH - 1)}…` : text;
}

function agentRow(agent: AgentStatus): string[] {
  const { input, output, cacheRead, cacheCreation } = agent.tokens;
  return [
    agent.name,
    agent.state,
    agent.currentTool ?? NONE,
    agent.lastActivityAt ?? NONE,
    `$${agent.costUsd.toFixed(2)}`,
    String(input + output + cacheRead + cacheCreation),
    agent.tools.join(", ") || NONE,
    shorten(clean(agent.soulFirstLine)),
  ];
}

export function formatStatus({ team, agents }: StatusOutput): string {
  const { maxAgents, maxTotal, hours, idleMinutes } = team.limits;
  const lines = [
    ["Team", team.name],
    ["State", team.failure === null ? team.state : `${team.state}: ${team.failure}`],
    ["Supervisor", team.supervisor],
    ["Ref", team.ref ?? NONE],
    ["Started", team.startedAt ?? NONE],
    ["Ended", team.endedAt ?? NONE],
    ["Spec", team.spec],
    ["Claude", team.claudeVersion ?? NONE],
    [
      "Limits",
      `${maxAgents} at once besides lead, ${maxTotal} in total, ${hours ?? "no"} hours, ${idleMinutes} idle minutes`,
    ],
    ["Agents", `${team.runningAgents} running, ${team.totalAgents} in total`],
    ...(team.repo === undefined
      ? []
      : [
          ["Repository", clean(team.repo)],
          ["Branches", `${team.teamBranch ?? NONE}, from ${team.baseBranch ?? NONE}`],
          ["Pull requests", clean(team.openPrs?.join(", ") ?? "") || NONE],
        ]),
    ["Last post", String(team.lastSeq ?? NONE)],
  ];
  const header = ["AGENT", "STATE", "TOOL", "LAST ACTIVITY", "COST", "TOKENS", "TOOLS", "SOUL"];
  return [
    alignColumns(lines),
    ...(agents.length === 0 ? [] : ["", alignColumns([header, ...agents.map(agentRow)])]),
    ...(team.report === undefined ? [] : ["", clean(formatReport(team.name, team.report))]),
  ].join("\n");
}

function formatPost(post: Post): string {
  const receivers = post.to.length === 0 ? "all" : post.to.join(", ");
  const answers = post.reply_to === null ? "" : `, answers ${post.reply_to}`;
  const lines = [post.body, ...post.attachments.map((path) => `Attachment: ${path}`)]
    .flatMap((text) => clean(text).split("\n"))
    .map((line) => `  ${line}`);
  return [
    `${post.seq}  ${post.room}  ${post.author} → ${receivers}  ${post.createdAt}${answers}`,
    ...lines,
  ].join("\n");
}

export function formatChat({ posts }: ChatOutput): string {
  return posts.length === 0 ? "There are no posts." : posts.map(formatPost).join("\n\n");
}

export function formatList({ teams }: ListOutput): string {
  if (teams.length === 0) {
    return "There are no teams.";
  }
  return alignColumns([
    ["TEAM", "STATE", "STARTED", "REF"],
    ...teams.map(({ name, state, startedAt, ref }) => [
      name,
      state,
      startedAt ?? NONE,
      ref ?? NONE,
    ]),
  ]);
}
