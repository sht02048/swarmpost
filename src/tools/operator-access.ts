import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";

import { postBodySchema, type Posted, postedSchema } from "../contract/index.ts";

export const SAY_PATH = "/say";

const operatorAccessSchema = z.object({ url: z.url(), token: z.string() });

export type OperatorAccess = z.infer<typeof operatorAccessSchema>;

export const sayRequestSchema = z.object({
  body: postBodySchema,
  to: z.array(z.string()).optional(),
  room: z.string().optional(),
});

export type SayRequest = z.input<typeof sayRequestSchema>;

const sayAnswerSchema = z.union([postedSchema, z.object({ error: z.string() })]);

export async function saveOperatorAccess(path: string, access: OperatorAccess): Promise<void> {
  await writeFile(path, JSON.stringify(access), { mode: 0o600 });
}

export async function sendAsHuman(
  accessPath: string,
  request: SayRequest,
): Promise<Posted | { error: string }> {
  const access = operatorAccessSchema.parse(JSON.parse(await readFile(accessPath, "utf8")));
  const response = await fetch(new URL(SAY_PATH, access.url), {
    method: "POST",
    headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  return sayAnswerSchema.parse(await response.json());
}
