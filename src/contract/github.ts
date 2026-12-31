import { z } from "zod";

const MAX_TITLE_LENGTH = 256;
const MAX_BODY_LENGTH = 60_000;

const branchSchema = z
  .string()
  .min(1)
  .describe("A branch of the team that is in the hub, such as swarm/<team>");

/** Input of the tool `push`, which an agent with `github` has. */
export const pushInputSchema = z.object({ branch: branchSchema });

/** Output of the tool `push`: what is on GitHub now. */
export const pushOutputSchema = z.object({ branch: z.string(), commit: z.string() });

/** Output of the tool `push`. */
export type PushOutput = z.infer<typeof pushOutputSchema>;

/** Input of the tool `open_pr`, which an agent with `github` has. */
export const openPrInputSchema = z.object({
  branch: branchSchema,
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  body: z.string().max(MAX_BODY_LENGTH),
});

/** Input of the tool `open_pr`. */
export type OpenPrInput = z.infer<typeof openPrInputSchema>;

/** Output of the tool `open_pr`: the link of the pull request. */
export const openPrOutputSchema = z.object({ url: z.string() });

/** Output of the tool `open_pr`. */
export type OpenPrOutput = z.infer<typeof openPrOutputSchema>;
