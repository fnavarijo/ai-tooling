import { GithubReadError, type GithubReader, type IssueHit } from "@ai-tooling/github";
import { describe, expect, it } from "vitest";
import { createEngagement, type Logger } from "./engagement.js";
import { FakeGithub } from "./fake-github.js";
import { FakeLlm } from "./fake-llm.js";
import { FakeSlack } from "./fake-slack.js";

const BOT_ID = "B_BOT";
const BOT_USER_ID = "U_BOT";

/** Read-only GitHub fake: seeded issues, every call recorded, optional failure. */
class FakeReader implements GithubReader {
  readonly calls: Array<{ method: string; repo: string; arg: string }> = [];
  issues: IssueHit[] = [];
  failWith: Error | undefined;
  async searchIssues(repo: string, query: string) {
    this.record("searchIssues", repo, query);
    return this.issues;
  }
  async searchCode(repo: string, query: string) {
    this.record("searchCode", repo, query);
    return [];
  }
  async readFile(repo: string, path: string) {
    this.record("readFile", repo, path);
    return { type: "file" as const, path, content: "" };
  }
  private record(method: string, repo: string, arg: string) {
    this.calls.push({ method, repo, arg });
    if (this.failWith) throw this.failWith;
  }
}

function setup(channelDefaults: Record<string, string> = { C1: "acme/foody" }) {
  const slack = new FakeSlack(BOT_ID);
  const llm = new FakeLlm();
  const reader = new FakeReader();
  const logs: Array<Record<string, unknown>> = [];
  const log: Logger = { info: (details) => logs.push(details), error: () => {} };
  const engagement = createEngagement({
    slack,
    llm,
    github: new FakeGithub(),
    reader,
    log,
    botId: BOT_ID,
    botUserId: BOT_USER_ID,
    skill: { name: "grilling", systemPrompt: "PROMPT", model: "claude-opus-5-5", effort: "high" },
    repos: { channelDefaults, languages: {} },
  });
  const mention = (channel: string, text: string) => {
    slack.seed(channel, "100.1", { ts: "100.1", user: "U_ANA", text });
    return engagement.onMention({ channel, ts: "100.1", text });
  };
  return { llm, reader, logs, slack, mention, engagement };
}

const toolNames = (request: { tools?: Array<{ name: string }> } | undefined) =>
  (request?.tools ?? []).map((t) => t.name);

describe("research tools during grilling", () => {
  it("offers the model the read-only tools alongside propose_draft when the channel has a repo", async () => {
    const { llm, mention } = setup();

    await mention("C1", `<@${BOT_USER_ID}> exportar pedidos`);

    expect(toolNames(llm.requests[0] as never)).toEqual([
      "search_issues",
      "read_file",
      "search_code",
      "propose_draft",
    ]);
  });

  it("runs a lookup against the channel's repo, feeds the result back, and logs the call", async () => {
    const { llm, reader, logs, slack, mention } = setup();
    reader.issues = [{ number: 42, title: "Exportar pedidos", state: "open", url: "https://x/42" }];
    llm.callToolNext("search_issues", { query: "exportar pedidos" });
    llm.replyNext("Ya existe #42 sobre esto.");

    await mention("C1", `<@${BOT_USER_ID}> exportar pedidos`);

    expect(reader.calls).toEqual([
      { method: "searchIssues", repo: "acme/foody", arg: "exportar pedidos" },
    ]);
    expect(JSON.stringify(llm.requests[1]?.messages.at(-1))).toContain(
      "#42 [open] Exportar pedidos",
    );
    expect(slack.posted.map((p) => p.text)).toEqual(["Ya existe #42 sobre esto."]);
    expect(logs[0]).toMatchObject({ outcome: "reply", toolCalls: ["search_issues"] });
  });

  it("tells the model about a rate limit and still answers the turn", async () => {
    const { llm, reader, slack, mention } = setup();
    reader.failWith = new GithubReadError("rate_limited", "API rate limit exceeded");
    llm.callToolNext("search_issues", { query: "x" });
    llm.replyNext("*1. ¿Quién lo usa?*");

    await mention("C1", `<@${BOT_USER_ID}> exportar pedidos`);

    const result = JSON.stringify(llm.requests[1]?.messages.at(-1));
    expect(result).toContain('"is_error":true');
    expect(result).toMatch(/rate limit/i);
    expect(slack.posted.map((p) => p.text)).toEqual(["*1. ¿Quién lo usa?*"]);
  });

  it("offers no research tools when the conversation has no target repo yet", async () => {
    const { llm, mention } = setup({});

    await mention("D1", `<@${BOT_USER_ID}> exportar pedidos`);

    expect(toolNames(llm.requests[0] as never)).toEqual(["propose_draft"]);
    expect(llm.requests[0]?.system).toMatch(/no research tools/i);
  });

  /** Runs one turn in `channel` after `earlier` messages and reports which repo the tools hit. */
  async function researchedRepo(
    channel: string,
    earlier: Array<{ ts: string; text: string; bot?: boolean; draftRepo?: string }>,
    channelDefaults: Record<string, string> = { C1: "acme/foody" },
  ) {
    const ctx = setup(channelDefaults);
    for (const m of earlier) {
      ctx.slack.seed(channel, "100.1", {
        ts: m.ts,
        text: m.text,
        ...(m.bot ? { botId: BOT_ID } : { user: "U_ANA" }),
        ...(m.draftRepo !== undefined
          ? {
              metadata: {
                eventType: "requirements_draft",
                payload: {
                  status: "draft",
                  repo: m.draftRepo,
                  language: "es",
                  title: "T",
                  version: 1,
                },
              },
            }
          : {}),
      });
    }
    ctx.llm.callToolNext("search_issues", { query: "pedidos" });
    ctx.llm.replyNext("ok");
    ctx.slack.seed(channel, "100.1", { ts: "100.9", user: "U_ANA", text: "sigue" });
    await ctx.engagement.onMessage({ channel, threadTs: "100.1", ts: "100.9", text: "sigue" });
    return { repos: ctx.reader.calls.map((c) => c.repo), system: ctx.llm.requests[0]?.system };
  }

  it("researches the repo the user named in a DM, once the App can access it", async () => {
    const { repos, system } = await researchedRepo("D1", [
      { ts: "100.1", text: "exportar pedidos" },
      { ts: "100.2", text: "¿En qué repo?", bot: true },
      { ts: "100.3", text: "en ACME/Docs" },
    ]);

    expect(repos).toEqual(["acme/docs"]);
    expect(system).toContain("research tools act on acme/docs");
  });

  it("offers no research tools in a DM whose named repo the App cannot access", async () => {
    const ctx = await researchedRepo("D1", [
      { ts: "100.1", text: "exportar pedidos" },
      { ts: "100.2", text: "¿En qué repo?", bot: true },
      { ts: "100.3", text: "en acme/secret" },
    ]);

    expect(ctx.repos).toEqual([]);
  });

  it("researches the repo of the current draft, even when it differs from the channel default", async () => {
    const { repos } = await researchedRepo("C1", [
      { ts: "100.1", text: "exportar pedidos" },
      { ts: "100.2", text: "## Context", bot: true, draftRepo: "acme/docs" },
    ]);

    expect(repos).toEqual(["acme/docs"]);
  });

  it("offers no research tools for a channel default the App cannot access", async () => {
    const { repos } = await researchedRepo("C9", [{ ts: "100.1", text: "exportar pedidos" }], {
      C9: "acme/secret",
    });

    expect(repos).toEqual([]);
  });
});
