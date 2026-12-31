import { z } from "zod";

const MAX_ARGS = 100;
const MAX_ARG_LENGTH = 10_000;

/** Input of the tool `browser`, which an agent with `browser` has. */
export const browserInputSchema = z.object({
  args: z
    .array(z.string().max(MAX_ARG_LENGTH))
    .max(MAX_ARGS)
    .describe("The arguments of the browser command, one per item. No shell reads them"),
});

/** Output of the tool `browser`: what the operator's browser command printed and how it ended. */
export const browserOutputSchema = z.object({
  exitCode: z.int().nullable().describe("null when a signal ended the command"),
  stdout: z.string(),
  stderr: z.string(),
});

/** Output of the tool `browser`. */
export type BrowserOutput = z.infer<typeof browserOutputSchema>;
