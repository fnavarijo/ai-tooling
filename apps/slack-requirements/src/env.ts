import { z } from "zod";

const envSchema = z.object({
  SLACK_BOT_TOKEN: z.string().startsWith("xoxb-", "must be a bot token starting with xoxb-"),
  SLACK_APP_TOKEN: z.string().startsWith("xapp-", "must be an app-level token starting with xapp-"),
  ANTHROPIC_API_KEY: z.string().min(1, "must not be empty"),
  GITHUB_APP_ID: z.string().regex(/^\d+$/, "must be the numeric GitHub App ID"),
  GITHUB_APP_PRIVATE_KEY: z
    .string()
    // .env files and hosting dashboards often store the PEM on one line with literal \n.
    .transform((key) => key.replaceAll("\\n", "\n"))
    .refine((key) => key.includes("-----BEGIN") && key.includes("\n"), {
      message: "must be the GitHub App private key in PEM format",
    }),
});

export type Env = z.infer<typeof envSchema>;

export type LoadEnvResult = { ok: true; env: Env } | { ok: false; error: string };

/** Validates secrets from the environment. Unknown variables are dropped. */
export function loadEnv(source: Record<string, string | undefined>): LoadEnvResult {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) return { ok: true, env: parsed.data };
  const lines = parsed.error.issues.map((issue) => {
    const name = issue.path.join(".");
    const reason = issue.code === "invalid_type" ? "is missing" : issue.message;
    return `  - ${name} ${reason}`;
  });
  return { ok: false, error: `Invalid environment configuration:\n${lines.join("\n")}` };
}
