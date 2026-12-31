import { planLead } from "./lead-plan.ts";
import { supervise } from "./supervise.ts";
import { supervisorModeSchema } from "./supervisor-launch.ts";

const [root = "", mode = ""] = process.argv.slice(2);
await supervise(root, supervisorModeSchema.parse(mode), (team) => [planLead(team)]);
