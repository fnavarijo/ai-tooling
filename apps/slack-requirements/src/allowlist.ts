import { sameRepo } from "@ai-tooling/github";

/**
 * The repos the bot may target: those the GitHub App installation can access (see spec,
 * "Target repository"). Loaded from GitHub and cached; a repo missing from the cache triggers
 * one reload before it is rejected, so a newly installed repo works without a restart.
 */
export interface RepoAllowlist {
  /**
   * The repo as GitHub spells it, if allowlisted (matched case-insensitively); else undefined.
   * A miss reloads the list once unless `reloadOnMiss` is false (e.g. scanning free text).
   */
  resolve(repo: string, options?: { reloadOnMiss?: boolean }): Promise<string | undefined>;
  /** Every allowlisted repo, sorted. */
  list(): Promise<string[]>;
}

export interface AllowlistOptions {
  /** How long a loaded list is trusted before the next use reloads it. */
  maxAgeMs: number;
  /** Clock, for tests. */
  now?: () => number;
}

export function createRepoAllowlist(
  listRepos: () => Promise<string[]>,
  options: AllowlistOptions,
): RepoAllowlist {
  const now = options.now ?? Date.now;
  let cached: { repos: string[]; loadedAt: number } | undefined;
  let loading: Promise<string[]> | undefined;

  function reload(): Promise<string[]> {
    // Concurrent callers share one request; a failed load is not cached.
    loading ??= listRepos()
      .then((repos) => {
        const sorted = [...repos].sort((a, b) => a.localeCompare(b));
        cached = { repos: sorted, loadedAt: now() };
        return sorted;
      })
      .finally(() => {
        loading = undefined;
      });
    return loading;
  }

  async function current(): Promise<{ repos: string[]; fresh: boolean }> {
    if (cached && now() - cached.loadedAt < options.maxAgeMs) {
      return { repos: cached.repos, fresh: false };
    }
    return { repos: await reload(), fresh: true };
  }

  const find = (repos: string[], repo: string) => repos.find((r) => sameRepo(r, repo));

  return {
    async resolve(repo, { reloadOnMiss = true } = {}) {
      const { repos, fresh } = await current();
      const found = find(repos, repo);
      if (found || fresh || !reloadOnMiss) return found;
      return find(await reload(), repo);
    },
    async list() {
      return (await current()).repos;
    },
  };
}
