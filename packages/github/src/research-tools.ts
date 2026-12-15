import { GithubReadError, type GithubReader, type RepoContent } from "./github-reader.js";

/**
 * A tool the model may call. Shaped like `Tool` in `@ai-tooling/llm` (which this package does
 * not depend on): `run` returns the tool result text, and a thrown error becomes an error result.
 */
export interface ResearchTool {
  definition: {
    name: string;
    description: string;
    input_schema: {
      type: "object";
      additionalProperties: false;
      required: string[];
      properties: Record<string, unknown>;
    };
  };
  run(input: unknown): Promise<string>;
}

export interface ResearchToolOptions {
  /** Longest tool result, in characters; longer output is cut and marked truncated. */
  maxChars?: number;
}

/** Roughly 5k tokens per result, so a few lookups fit comfortably in one turn. */
const DEFAULT_MAX_CHARS = 20_000;

/** Names of the tools `createResearchTools` returns, in order, for prompts built ahead of a turn. */
export const RESEARCH_TOOL_NAMES = ["search_issues", "read_file", "search_code"] as const;

/**
 * The model's read-only research tools, all bound to `repo`: the model cannot pick another
 * repo, and the reader has no write operations. GitHub failures (rate limits included) become
 * errors the tool loop reports to the model, so a failed lookup never fails the turn.
 */
export function createResearchTools(
  reader: GithubReader,
  repo: string,
  options: ResearchToolOptions = {},
): ResearchTool[] {
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const tool = (
    name: string,
    description: string,
    field: string,
    fieldDescription: string,
    run: (value: string) => Promise<string>,
  ): ResearchTool => ({
    definition: {
      name,
      description,
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: [field],
        properties: { [field]: { type: "string", description: fieldDescription } },
      },
    },
    async run(input) {
      const value = stringField(input, field);
      try {
        return cap(await run(value), maxChars);
      } catch (error) {
        throw new Error(forModel(error));
      }
    },
  });

  return [
    tool(
      "search_issues",
      `Searches the issues of ${repo} (open and closed). Use it to find duplicate or related issues before asking the user, and mention them by number. ${SCOPE_NOTE}`,
      "query",
      "Search terms, e.g. key words of the request. GitHub issue search syntax is allowed, except repo:, org: and user:.",
      async (query) => {
        const hits = await reader.searchIssues(repo, withinRepo(query));
        if (hits.length === 0) return `No issues found in ${repo} for "${query}".`;
        return hits.map((h) => `#${h.number} [${h.state}] ${h.title}\n${h.url}`).join("\n");
      },
    ),
    tool(
      "read_file",
      `Reads a file, or lists a directory, on the default branch of ${repo}. Use it to settle facts from the README, docs or code instead of asking the user.`,
      "path",
      'Path from the repo root, e.g. "README.md" or "docs"; "." lists the root.',
      async (path) => formatContent(await reader.readFile(repo, repoPath(path))),
    ),
    tool(
      "search_code",
      `Searches the code on the default branch of ${repo} and returns matching file paths. Use it to locate relevant code and conventions, then read_file to read them. ${SCOPE_NOTE}`,
      "query",
      "Search terms, e.g. an identifier or phrase. At least one term besides qualifiers; repo:, org: and user: are not allowed.",
      async (query) => {
        const hits = await reader.searchCode(repo, withinRepo(query));
        if (hits.length === 0) return `No code found in ${repo} for "${query}".`;
        return hits.map((h) => h.path).join("\n");
      },
    ),
  ];
}

const SCOPE_NOTE = "Searches stay in this repo: repo:, org: and user: qualifiers are removed.";

/** Qualifiers that would widen a search beyond the target repo (GitHub ORs several `repo:`). */
const SCOPE_QUALIFIER = /(?:^|\s)-?(?:repo|org|user):(?:"[^"]*"|\S*)/gi;

/** A scope qualifier anywhere, e.g. inside parentheses, where stripping would break the query. */
const ANY_SCOPE_QUALIFIER = /(?<!\w)-?(?:repo|org|user):/i;

/**
 * The model's query without scope qualifiers, so the reader's own `repo:<target>` is the only
 * scope. Throws when a qualifier is left that could not be stripped cleanly, or when nothing
 * else is left to search for.
 */
function withinRepo(query: string): string {
  const stripped = query.replace(SCOPE_QUALIFIER, " ").replace(/\s+/g, " ").trim();
  if (ANY_SCOPE_QUALIFIER.test(stripped)) {
    throw new Error(
      "query must not use repo:, org: or user: qualifiers; searches stay in this repo",
    );
  }
  if (stripped === "") {
    throw new Error("query needs search terms besides repo:, org: or user: qualifiers");
  }
  return stripped;
}

function stringField(input: unknown, field: string): string {
  const value =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>)[field]
      : undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

/** Repo-relative path as GitHub expects it: no leading slash, "" for the root. */
function repoPath(path: string): string {
  const relative = path.replace(/^\/+/, "");
  return relative === "." ? "" : relative;
}

function formatContent(content: RepoContent): string {
  if (content.type === "file") return content.content;
  const entries = content.entries.map((e) => (e.type === "dir" ? `${e.name}/` : e.name));
  return `Directory ${content.path || "/"}:\n${entries.join("\n")}`;
}

function cap(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n[truncated: showed ${maxChars} of ${text.length} characters]`;
}

/** What the model is told when a lookup fails. */
function forModel(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof GithubReadError)) return `GitHub lookup failed: ${message}`;
  switch (error.kind) {
    case "rate_limited":
      return "GitHub rate limit reached. Do not retry this lookup in this turn; carry on without it, or ask the user.";
    case "not_found":
      return `Not found: ${message}`;
    case "invalid":
      return `Invalid request: ${message}`;
    default:
      return `GitHub lookup failed: ${message}`;
  }
}
