import { describe, expect, it } from "vitest";
import {
  type CodeHit,
  GithubReadError,
  type GithubReader,
  type IssueHit,
  type RepoContent,
} from "./github-reader.js";
import { createResearchTools, RESEARCH_TOOL_NAMES } from "./research-tools.js";

/** In-memory GithubReader: answers from seeded data and records every call. */
class FakeReader implements GithubReader {
  readonly calls: Array<{ method: string; repo: string; arg: string }> = [];
  issues: IssueHit[] = [];
  code: CodeHit[] = [];
  files = new Map<string, RepoContent>();
  failWith: Error | undefined;

  async searchIssues(repo: string, query: string) {
    this.record("searchIssues", repo, query);
    return this.issues;
  }
  async searchCode(repo: string, query: string) {
    this.record("searchCode", repo, query);
    return this.code;
  }
  async readFile(repo: string, path: string) {
    this.record("readFile", repo, path);
    const found = this.files.get(path);
    if (!found) throw new GithubReadError("not_found", `${path} not found`);
    return found;
  }
  private record(method: string, repo: string, arg: string) {
    this.calls.push({ method, repo, arg });
    if (this.failWith) throw this.failWith;
  }
}

function setup(options: { maxChars?: number } = {}) {
  const reader = new FakeReader();
  const tools = createResearchTools(reader, "acme/foody", options);
  const tool = (name: string) => {
    const found = tools.find((t) => t.definition.name === name);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  };
  return { reader, tools, tool };
}

describe("createResearchTools", () => {
  it("offers search_issues, read_file and search_code, and nothing that writes", () => {
    const { tools } = setup();
    expect(tools.map((t) => t.definition.name)).toEqual([
      "search_issues",
      "read_file",
      "search_code",
    ]);
    expect(tools.map((t) => t.definition.name)).toEqual([...RESEARCH_TOOL_NAMES]);
    for (const t of tools) {
      expect(t.definition.input_schema.properties).not.toHaveProperty("repo");
      expect(t.definition.description).toMatch(/acme\/foody/);
    }
  });

  it("search_issues lists matching issues in the target repo with number, state and title", async () => {
    const { reader, tool } = setup();
    reader.issues = [
      {
        number: 42,
        title: "Exportar pedidos a CSV",
        state: "open",
        url: "https://github.com/acme/foody/issues/42",
      },
      {
        number: 7,
        title: "Export old",
        state: "closed",
        url: "https://github.com/acme/foody/issues/7",
      },
    ];

    const result = await tool("search_issues").run({ query: "exportar pedidos" });

    expect(reader.calls).toEqual([
      { method: "searchIssues", repo: "acme/foody", arg: "exportar pedidos" },
    ]);
    expect(result).toContain("#42 [open] Exportar pedidos a CSV");
    expect(result).toContain("https://github.com/acme/foody/issues/42");
    expect(result).toContain("#7 [closed] Export old");
  });

  it("says so when a search finds nothing", async () => {
    const { tool } = setup();
    expect(await tool("search_issues").run({ query: "nada" })).toMatch(/no issues found/i);
    expect(await tool("search_code").run({ query: "nada" })).toMatch(/no code found/i);
  });

  it("search_code lists matching file paths in the target repo", async () => {
    const { reader, tool } = setup();
    reader.code = [{ path: "src/orders/export.ts", url: "https://github.com/x" }];

    const result = await tool("search_code").run({ query: "exportOrders" });

    expect(reader.calls).toEqual([
      { method: "searchCode", repo: "acme/foody", arg: "exportOrders" },
    ]);
    expect(result).toContain("src/orders/export.ts");
  });

  it("read_file returns a file's content, and a directory's entries", async () => {
    const { reader, tool } = setup();
    reader.files.set("README.md", { type: "file", path: "README.md", content: "# Foody" });
    reader.files.set("docs", {
      type: "dir",
      path: "docs",
      entries: [
        { name: "adr", type: "dir" },
        { name: "setup.md", type: "file" },
      ],
    });

    expect(await tool("read_file").run({ path: "/README.md" })).toContain("# Foody");
    expect(reader.calls[0]).toEqual({ method: "readFile", repo: "acme/foody", arg: "README.md" });
    const listing = await tool("read_file").run({ path: "docs" });
    expect(listing).toContain("adr/");
    expect(listing).toContain("setup.md");
  });

  it("cuts long output to the cap and says it was truncated", async () => {
    const { reader, tool } = setup({ maxChars: 100 });
    reader.files.set("big.txt", { type: "file", path: "big.txt", content: "x".repeat(500) });

    const result = await tool("read_file").run({ path: "big.txt" });

    expect(result.length).toBeLessThan(200);
    expect(result).toMatch(/truncated/i);
    expect(result).toMatch(/500/);
  });

  it.each([
    ["rate_limited", /rate limit/i],
    ["not_found", /not found/i],
    ["invalid", /invalid/i],
  ] as const)("turns a %s error into a message for the model", async (kind, pattern) => {
    const { reader, tool } = setup();
    reader.failWith = new GithubReadError(kind, "boom");

    await expect(tool("search_issues").run({ query: "x" })).rejects.toThrow(pattern);
  });

  it("strips repo:, org: and user: qualifiers so a search never leaves the target repo", async () => {
    const { reader, tool } = setup();

    await tool("search_issues").run({ query: "export REPO:acme/secret is:open Org:acme" });
    await tool("search_code").run({ query: 'user:mallory -repo:"acme/foody" exportOrders' });

    expect(reader.calls.map((c) => c.arg)).toEqual(["export is:open", "exportOrders"]);
    for (const name of ["search_issues", "search_code"]) {
      expect(tool(name).definition.description).toMatch(/repo:, org: and user:/);
    }
  });

  it("rejects a search made only of scope qualifiers, before calling GitHub", async () => {
    const { reader, tool } = setup();

    await expect(tool("search_code").run({ query: "repo:acme/secret org:acme" })).rejects.toThrow(
      /search terms/,
    );
    expect(reader.calls).toEqual([]);
  });

  it.each(["(repo:acme/secret)", "foo (org:acme OR bar)"])(
    "rejects a scope qualifier it cannot strip cleanly, like %j",
    async (query) => {
      const { reader, tool } = setup();

      await expect(tool("search_issues").run({ query })).rejects.toThrow(/repo:, org: or user:/);
      expect(reader.calls).toEqual([]);
    },
  );

  it("rejects input without the required field before calling GitHub", async () => {
    const { reader, tool } = setup();

    await expect(tool("search_issues").run({})).rejects.toThrow(/query/);
    await expect(tool("read_file").run({ path: "  " })).rejects.toThrow(/path/);
    expect(reader.calls).toEqual([]);
  });
});
