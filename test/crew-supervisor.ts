import { planLead } from "../src/team/lead.ts";
import { supervise } from "../src/team/supervise.ts";

const [root = "", ...peers] = process.argv.slice(2);

await supervise(root, "run", (team) => [
  planLead(team),
  ...peers.map((name) => ({
    name,
    soul: `Who: You are ${name}.`,
    createFirstInput: () => "Wait for posts.",
  })),
]);
