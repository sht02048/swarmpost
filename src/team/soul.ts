const SHORTEST_ADVISED = 300;
const LONGEST_ADVISED = 1_500;
const MAX_LINE_LENGTH = 200;
const SAYS_NOTHING = /^\s*$|:\s*$/;
const WHO = /^\s*who:\s*/i;

export function toOneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

export function readFirstLine(soul: string): string {
  const lines = soul.split("\n");
  return toOneLine(lines.find((line) => !SAYS_NOTHING.test(line)) ?? lines[0] ?? "");
}

export function describeSoul(soul: string): string {
  const line = readFirstLine(soul).replace(WHO, "");
  return line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH - 1)}…` : line;
}

export function adviseOnLength(soul: string): string | undefined {
  return soul.length >= SHORTEST_ADVISED && soul.length <= LONGEST_ADVISED
    ? undefined
    : `The soul has ${soul.length.toLocaleString("en-US")} characters. 300 to 1,500 is the recommended length. The agent has started with it all the same.`;
}
