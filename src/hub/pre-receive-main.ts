import { text } from "node:stream/consumers";

import { describeError } from "../team/operator-error.ts";
import { checkPush } from "./push-check.ts";

const MAX_SHOWN = 20;

async function readProblems(): Promise<string[]> {
  try {
    const updates = (await text(process.stdin))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [before = "", after = "", ref = ""] = line.split(" ");
        return { before, after, ref };
      });
    return checkPush(updates, Number(process.argv[2]));
  } catch (error) {
    return [`the push could not be checked: ${describeError(error)}`];
  }
}

const problems = await readProblems();
if (problems.length > 0) {
  const hidden = problems.length - MAX_SHOWN;
  console.error(
    [
      "The hub refused this push:",
      ...problems.slice(0, MAX_SHOWN).map((problem) => `- ${problem}.`),
      ...(hidden > 0 ? [`- and ${hidden} more.`] : []),
      "Every commit in a push is checked, so change the commits that you have not pushed yet. A new commit on top does not help.",
    ].join("\n"),
  );
  process.exitCode = 1;
}
