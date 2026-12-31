import { z } from "zod";

/** Version of the JSON contract. Every `--json` output carries it. */
export const protocol = 1;

/** Output of `swarmpost --version --json`. */
export const versionOutputSchema = z.object({
  protocol: z.literal(protocol),
  version: z.string(),
});

/** Output of `swarmpost --version --json`. */
export type VersionOutput = z.infer<typeof versionOutputSchema>;
