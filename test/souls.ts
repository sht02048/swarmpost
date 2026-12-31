export function createSoul(who: string, length = 600): string {
  const soul = [
    `Who: ${who}`,
    "Owns: the command line and its tests.",
    "Does not: change the server.",
    "Decides: how the command line is built. Lead decides who builds what.",
    "Works with: lead.",
    "When idle: tell lead and wait.",
  ].join("\n");
  return soul.padEnd(length, "x");
}
