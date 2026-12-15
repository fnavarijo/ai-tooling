import { sameRepo } from "@ai-tooling/github";
import type { RepoAllowlist } from "./allowlist.js";
import type { IssueLanguage } from "./draft.js";
import type { ThreadMessage } from "./slack-port.js";

/** Where issues go and in which language (see spec, "Target repository" and "The issue"). */
export interface RepoSettings {
  /** Slack channel ID → default `owner/name`. */
  channelDefaults: Record<string, string>;
  /** `owner/name` → issue language; Spanish when absent. */
  languages: Record<string, IssueLanguage>;
}

/** An `owner/name` written in a message. */
const REPO_MENTION = /[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/g;

const languageNames: Record<IssueLanguage, string> = { es: "Spanish", en: "English" };

/**
 * Picks the repo a conversation targets, always one the GitHub App can access (the allowlist),
 * and tells the model which repos it may use.
 */
export function createRepoSelection(allowlist: RepoAllowlist, repos: RepoSettings) {
  /** The issue language configured for a repo (keys match case-insensitively); Spanish by default. */
  function languageOf(repo: string): IssueLanguage {
    const key = Object.keys(repos.languages).find((k) => sameRepo(k, repo));
    return (key && repos.languages[key]) || "es";
  }

  /** The channel's default repo as GitHub spells it, when allowlisted. */
  async function channelDefault(
    channel: string,
    options?: { reloadOnMiss?: boolean },
  ): Promise<string | undefined> {
    const configured = repos.channelDefaults[channel];
    return configured ? allowlist.resolve(configured, options) : undefined;
  }

  return {
    languageOf,

    /**
     * The draft's target repo, always an allowlisted one: the model's choice when the App can
     * access it (the conversation pointed there, or a revision changed it), else the channel
     * default when allowlisted, else none. `rejected` is the model's choice when the App cannot
     * access it.
     */
    async choose(
      channel: string,
      proposed: string,
    ): Promise<{ repo: string | undefined; rejected?: string }> {
      const wanted = proposed.trim();
      const chosen = wanted ? await allowlist.resolve(wanted) : undefined;
      if (chosen) return { repo: chosen };
      const repo = await channelDefault(channel);
      return wanted ? { repo, rejected: wanted } : { repo };
    },

    /**
     * The allowlisted repo a turn's research tools act on: the latest draft's repo, else the
     * channel default, else the last allowlisted `owner/name` a person wrote in the thread (how a
     * DM names its repo before the first draft). Undefined when none is allowlisted. Never asks
     * GitHub again on a miss: free text may name any number of unknown repos.
     */
    async researchTarget(
      channel: string,
      thread: ThreadMessage[],
      draftRepo: string | undefined,
    ): Promise<string | undefined> {
      const cached = { reloadOnMiss: false };
      const fromDraft = draftRepo ? await allowlist.resolve(draftRepo, cached) : undefined;
      if (fromDraft) return fromDraft;
      const fromChannel = await channelDefault(channel, cached);
      if (fromChannel) return fromChannel;
      for (const message of [...thread].reverse()) {
        if (message.botId !== undefined) continue;
        for (const [candidate] of Array.from(message.text.matchAll(REPO_MENTION)).reverse()) {
          const found = await allowlist.resolve(candidate, cached);
          if (found) return found;
        }
      }
      return undefined;
    },

    /**
     * Tells the model which repos it may target, each with its issue language, and which one is
     * the channel's default. Stable per channel while the allowlist does not change.
     */
    async context(
      channel: string,
      allowed: string[],
      researchRepo: string | undefined,
    ): Promise<string> {
      const heading = "# Target repository\n\n";
      const research = researchRepo
        ? `Your research tools act on ${researchRepo}.`
        : "You have no research tools in this conversation, since they need a target repo the GitHub App can access.";
      if (allowed.length === 0) {
        return `${heading}The GitHub App cannot access any repo yet, so no issue can be filed. Leave repo empty in the draft. ${research}`;
      }
      const list = allowed.map((r) => `- ${r} (${languageNames[languageOf(r)]})`).join("\n");
      const fallback = await channelDefault(channel, { reloadOnMiss: false });
      const choice = fallback
        ? `This channel's default repo is ${fallback}. Keep it unless the conversation is clearly about another repo from the list; then put that repo in the draft instead.`
        : "This conversation has no default repo. Before proposing the draft, settle which repo from the list the issue is for: infer it from the conversation if it is clear, otherwise ask. Put it in the draft as owner/name.";
      return `${heading}Issues can only be filed in these repos, each written in the language shown:\n${list}\n\n${choice} Never propose a repo outside the list. Write the issue (every field of the draft) in the target repo's language, whatever language the conversation is in.\n\n${research}`;
    },
  };
}
