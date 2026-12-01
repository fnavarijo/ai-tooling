import type { GithubAppCredentials } from "./github-client.js";
import { createInstallationResolver, statusOf } from "./installations.js";

export interface IssueHit {
  number: number;
  title: string;
  state: "open" | "closed";
  url: string;
}

export interface CodeHit {
  path: string;
  url: string;
}

export type RepoContent =
  | { type: "file"; path: string; content: string }
  | { type: "dir"; path: string; entries: Array<{ name: string; type: "file" | "dir" }> };

export type GithubReadErrorKind = "rate_limited" | "not_found" | "invalid" | "other";

/** A failed read, classified so the tools can tell the model what happened. */
export class GithubReadError extends Error {
  constructor(
    readonly kind: GithubReadErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "GithubReadError";
  }
}

/**
 * Read-only GitHub operations for the model's research tools. Deliberately separate from
 * `GithubClient`: the model's tools get this interface, which has no way to write.
 * Every method fails with a `GithubReadError`.
 */
export interface GithubReader {
  /** Issues (not pull requests) in `repo` matching `query`, best match first. */
  searchIssues(repo: string, query: string): Promise<IssueHit[]>;
  /** Files on `repo`'s default branch matching `query`. */
  searchCode(repo: string, query: string): Promise<CodeHit[]>;
  /** A file's text, or a directory's entries, on `repo`'s default branch. */
  readFile(repo: string, path: string): Promise<RepoContent>;
}

const PER_PAGE = 10;

/** GithubReader over a GitHub App installation. Every query is scoped to the given repo. */
export function createGithubAppReader(credentials: GithubAppCredentials): GithubReader {
  const forRepo = createInstallationResolver(credentials);

  return {
    searchIssues: (repo, query) =>
      classified(async () => {
        const { client } = await forRepo(repo);
        const { data } = await client.rest.search.issuesAndPullRequests({
          q: `${query} repo:${repo} is:issue`,
          per_page: PER_PAGE,
        });
        return data.items.map((item) => ({
          number: item.number,
          title: item.title,
          state: item.state === "closed" ? ("closed" as const) : ("open" as const),
          url: item.html_url,
        }));
      }),

    searchCode: (repo, query) =>
      classified(async () => {
        const { client } = await forRepo(repo);
        const { data } = await client.rest.search.code({
          q: `${query} repo:${repo}`,
          per_page: PER_PAGE,
        });
        return data.items.map((item) => ({ path: item.path, url: item.html_url }));
      }),

    readFile: (repo, path) =>
      classified(async () => {
        const { client, ref } = await forRepo(repo);
        const { data } = await client.rest.repos.getContent({ ...ref, path });
        if (Array.isArray(data)) {
          return {
            type: "dir" as const,
            path,
            entries: data.map((entry) => ({
              name: entry.name,
              type: entry.type === "dir" ? ("dir" as const) : ("file" as const),
            })),
          };
        }
        if (data.type !== "file" || !("content" in data)) {
          throw new GithubReadError("invalid", `${path} is a ${data.type}, not a file`);
        }
        // Files over 1 MB come back without content in the default format.
        if (data.content === "" && data.size > 0) {
          throw new GithubReadError("invalid", `${path} is too large to read (${data.size} bytes)`);
        }
        return {
          type: "file" as const,
          path,
          content: Buffer.from(data.content, "base64").toString("utf8"),
        };
      }),
  };
}

/** Runs a GitHub call, turning Octokit errors into `GithubReadError`s. */
async function classified<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toReadError(error);
  }
}

/** Classifies an Octokit error by HTTP status (403 only counts as a rate limit when it says so). */
export function toReadError(error: unknown): GithubReadError {
  if (error instanceof GithubReadError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new GithubReadError(kindOf(statusOf(error), message), message);
}

function kindOf(status: number | undefined, message: string): GithubReadErrorKind {
  if (status === 429 || (status === 403 && /rate limit/i.test(message))) return "rate_limited";
  if (status === 404) return "not_found";
  if (status === 422) return "invalid";
  return "other";
}
