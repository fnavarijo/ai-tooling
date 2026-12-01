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
  return { llm, reader, logs, slack, mention };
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
});
