import { z } from "zod";

const DOMAIN = /^(\*\.)?([a-z0-9-]+\.)+[a-z][a-z0-9-]*(:\d{1,5})?$/i;
const LOCALHOST = /(^|\.)localhost(:\d+)?$/i;

/**
 * A domain that agents may reach, such as `example.com`, `*.example.com`, or `example.com:443`.
 * Localhost and IP addresses are not accepted: they would open the operator's local services.
 */
export const allowedDomainSchema = z
  .string()
  .regex(DOMAIN, "must be a domain such as example.com or *.example.com")
  .refine((domain) => !LOCALHOST.test(domain), { message: "must not be localhost" });

/** The Claude Code settings that swarmpost generates for one agent. */
export const agentSettingsSchema = z.strictObject({
  permissions: z.strictObject({
    defaultMode: z.literal("dontAsk"),
    disableBypassPermissionsMode: z.literal("disable"),
    allow: z.array(z.string()),
    deny: z.array(z.string()),
  }),
  sandbox: z.strictObject({
    enabled: z.literal(true),
    failIfUnavailable: z.literal(true),
    autoAllowBashIfSandboxed: z.literal(true),
    allowUnsandboxedCommands: z.literal(false),
    filesystem: z.strictObject({
      allowWrite: z.array(z.string().startsWith("/")),
      denyRead: z.array(z.string().startsWith("/")),
    }),
    network: z.strictObject({
      allowedDomains: z.array(allowedDomainSchema),
      strictAllowlist: z.literal(true),
    }),
    credentials: z.strictObject({
      envVars: z.array(z.strictObject({ name: z.string(), mode: z.literal("deny") })),
    }),
  }),
  idleCompaction: z.literal(false),
  autoMemoryEnabled: z.literal(false),
});

/** The Claude Code settings that swarmpost generates for one agent. */
export type AgentSettings = z.infer<typeof agentSettingsSchema>;
