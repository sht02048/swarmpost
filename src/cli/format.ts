import type { AgentStatus, ListOutput, StatusOutput } from "../contract/index.ts";

const NONE = "-";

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

function agentRow(agent: AgentStatus): string[] {
  const { input, output, cacheRead, cacheCreation } = agent.tokens;
  return [
    agent.name,
    agent.state,
    agent.currentTool ?? NONE,
    agent.lastActivityAt ?? NONE,
    `$${agent.costUsd.toFixed(2)}`,
    String(input + output + cacheRead + cacheCreation),
  ];
}

export function formatStatus({ team, agents }: StatusOutput): string {
  const { maxAgents, maxTotal, hours } = team.limits;
  const lines = [
    ["Team", team.name],
    ["State", team.failure === null ? team.state : `${team.state}: ${team.failure}`],
    ["Supervisor", team.supervisor],
    ["Ref", team.ref ?? NONE],
    ["Started", team.startedAt ?? NONE],
    ["Ended", team.endedAt ?? NONE],
    ["Spec", team.spec],
    ["Claude", team.claudeVersion ?? NONE],
    ["Limits", `${maxAgents} at once, ${maxTotal} in total, ${hours ?? "no"} hours`],
    ["Agents", `${team.runningAgents} running, ${team.totalAgents} in total`],
  ];
  const header = ["AGENT", "STATE", "TOOL", "LAST ACTIVITY", "COST", "TOKENS"];
  return [
    alignColumns(lines),
    ...(agents.length === 0 ? [] : ["", alignColumns([header, ...agents.map(agentRow)])]),
  ].join("\n");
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
