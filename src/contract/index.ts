import { z } from "zod";

import { protocol } from "./protocol.ts";

export { protocol } from "./protocol.ts";
export * from "./agents.ts";
export * from "./board.ts";
export * from "./browser.ts";
export * from "./github.ts";
export * from "./settings.ts";
export * from "./team.ts";

/** Output of `swarmpost --version --json`. */
export const versionOutputSchema = z.object({
  protocol: z.literal(protocol),
  version: z.string(),
});

/** Output of `swarmpost --version --json`. */
export type VersionOutput = z.infer<typeof versionOutputSchema>;
