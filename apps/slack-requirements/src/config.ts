import type { Effort } from "@ai-tooling/llm";

/** Non-secret settings, committed (see spec, "Configuration"). Secrets live in env.ts. */
export const config = {
  /** The skill the bot runs in every thread. */
  activeSkill: "grilling",
  /** Model settings per skill. */
  skills: {
    grilling: { model: "claude-opus-5-5", effort: "high" },
  } satisfies Record<string, { model: string; effort: Effort }>,
} as const;
