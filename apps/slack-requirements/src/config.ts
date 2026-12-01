import type { Effort } from "@ai-tooling/llm";
import type { IssueLanguage } from "./draft.js";

/** Non-secret settings, committed (see spec, "Configuration"). Secrets live in env.ts. */
export const config = {
  /** The skill the bot runs in every thread. */
  activeSkill: "grilling",
  /** Model settings per skill. */
  skills: {
    grilling: { model: "claude-opus-5-5", effort: "high" },
  } satisfies Record<string, { model: string; effort: Effort }>,
  /** Slack channel ID → default target repo (`owner/name`), e.g. `C0123456789: "acme/foody"`. */
  channelRepos: {} satisfies Record<string, string> as Record<string, string>,
  /**
   * Context budget for a thread's history, in characters (roughly 4 per token), so it is
   * measured without calling the API. Over it, the oldest messages are dropped first, keeping
   * the opening message and the latest draft (see spec, "State").
   */
  contextBudgetChars: 400_000,
  /**
   * How long the list of repos the GitHub App can access (the allowlist) is cached. A repo
   * missing from it is re-checked once before being rejected.
   */
  allowlistMaxAgeMs: 10 * 60 * 1000,
  /** Target repo → issue language. Repos not listed get Spanish issues. Keys match case-insensitively. */
  repoLanguages: {} satisfies Record<string, IssueLanguage> as Record<string, IssueLanguage>,
} as const;
