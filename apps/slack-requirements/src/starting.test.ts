import { describe, expect, it } from "vitest";
import type { DraftInput } from "./draft.js";
import { createEngagement, type Logger } from "./engagement.js";
import { FakeGithub } from "./fake-github.js";
import { FakeLlm } from "./fake-llm.js";
import { FakeSlack } from "./fake-slack.js";
import { strings } from "./strings.js";

const BOT_ID = "B_BOT";
const BOT_USER_ID = "U_BOT";

const silentLog: Logger = { info() {}, error() {} };

function setup() {
  const slack = new FakeSlack(BOT_ID);
  const llm = new FakeLlm();
  const github = new FakeGithub();
  github.installedRepos.push("acme/shop");
  const engagement = createEngagement({
    slack,
    llm,
    github,
    log: silentLog,
    botId: BOT_ID,
    botUserId: BOT_USER_ID,
    skill: { name: "grilling", systemPrompt: "PROMPT", model: "claude-opus-5-5", effort: "high" },
    repos: { channelDefaults: { C1: "acme/foody" }, languages: {} },
  });
  return { slack, llm, github, engagement };
}

/** Simulates Ana writing in her DM with the bot: the message lands in Slack, then the event arrives. */
function anaDms(slack: FakeSlack, ts: string, text: string, threadTs?: string) {
  slack.seed("D9", threadTs ?? ts, { ts, user: "U_ANA", text });
  return { channel: "D9", channelType: "im", ts, text, ...(threadTs ? { threadTs } : {}) };
}

const draft: DraftInput = {
  title: "Exportar pedidos a CSV",
  repo: "acme/shop",
  context: "Soporte copia los pedidos a mano.",
  requirements: ["Exportar pedidos filtrados"],
  acceptance_criteria: ["Se descarga un CSV"],
  out_of_scope: ["Excel"],
  decisions: [{ decision: "Solo CSV", reason: "lo leen todas las herramientas" }],
  open_questions: [],
};

describe("starting from a DM", () => {
  it("answers a top-level DM in a thread under it", async () => {
    const { slack, llm, engagement } = setup();
    llm.replyNext("¿En qué repo va?");

    await engagement.onMessage(anaDms(slack, "100.1", "exportar pedidos"));

    expect(slack.posted).toEqual([{ channel: "D9", threadTs: "100.1", text: "¿En qué repo va?" }]);
    expect(String(llm.requests[0]?.messages[0]?.content)).toContain("exportar pedidos");
  });

  it("keeps answering in the DM thread, also when a reply mentions the bot", async () => {
    const { slack, engagement } = setup();
    await engagement.onMessage(anaDms(slack, "100.1", "exportar pedidos"));

    await engagement.onMessage(anaDms(slack, "100.3", "acme/shop", "100.1"));
    await engagement.onMessage(anaDms(slack, "100.5", `<@${BOT_USER_ID}> y en CSV`, "100.1"));

    expect(slack.posted.map((p) => p.threadTs)).toEqual(["100.1", "100.1", "100.1"]);
  });

  it("starts a new session for each new top-level DM", async () => {
    const { slack, engagement } = setup();

    await engagement.onMessage(anaDms(slack, "100.1", "exportar pedidos"));
    await engagement.onMessage(anaDms(slack, "200.1", "otra cosa"));

    expect(slack.posted.map((p) => p.threadTs)).toEqual(["100.1", "200.1"]);
  });

  it("ignores its own and edited messages in a DM", async () => {
    const { slack, engagement } = setup();

    await engagement.onMessage({ ...anaDms(slack, "100.1", "x"), botId: BOT_ID });
    await engagement.onMessage({ ...anaDms(slack, "100.2", "y"), subtype: "message_changed" });

    expect(slack.posted).toEqual([]);
  });
});

describe("/requirements", () => {
  const command = { channel: "C1", user: "U_ANA", text: "exportar pedidos a CSV" };
  const noPrivateReply = async () => {
    throw new Error("unexpected private reply");
  };

  it("posts a parent message with the request and answers in its thread", async () => {
    const { slack, llm, engagement } = setup();
    llm.replyNext("*1. ¿Quién lo usa?*");

    await engagement.onCommand(command, noPrivateReply);

    expect(slack.topLevel).toEqual([
      {
        channel: "C1",
        ts: "9000.000001",
        text: strings.commandParent("U_ANA", command.text),
        metadata: {
          event_type: "requirements_opening",
          event_payload: { user: "U_ANA", text: command.text },
        },
      },
    ]);
    expect(slack.posted).toEqual([
      { channel: "C1", threadTs: "9000.000001", text: "*1. ¿Quién lo usa?*" },
    ]);
  });

  it("uses the command text as the opening message from the user who ran it", async () => {
    const { slack, llm, engagement } = setup();

    await engagement.onCommand(command, noPrivateReply);

    expect(llm.requests[0]?.messages).toEqual([
      { role: "user", content: "<@U_ANA>: exportar pedidos a CSV" },
    ]);
    expect(llm.requests[0]?.system).toContain("acme/foody");
    expect(slack.posted).toHaveLength(1);
  });

  it("keeps the opening on later turns, also after a restart", async () => {
    const first = setup();
    first.llm.replyNext("*1. ¿Quién lo usa?*");
    await first.engagement.onCommand(command, noPrivateReply);
    const restarted = createEngagement({
      slack: first.slack,
      llm: first.llm,
      github: first.github,
      log: silentLog,
      botId: BOT_ID,
      botUserId: BOT_USER_ID,
      skill: { name: "grilling", systemPrompt: "PROMPT", model: "claude-opus-5-5", effort: "high" },
      repos: { channelDefaults: { C1: "acme/foody" }, languages: {} },
    });

    first.slack.seed("C1", "9000.000001", { ts: "9100.1", user: "U_ANA", text: "soporte" });
    await restarted.onMessage({
      channel: "C1",
      ts: "9100.1",
      threadTs: "9000.000001",
      text: "soporte",
    });

    expect(first.llm.requests.at(-1)?.messages).toEqual([
      { role: "user", content: "<@U_ANA>: exportar pedidos a CSV" },
      { role: "assistant", content: "*1. ¿Quién lo usa?*" },
      { role: "user", content: "<@U_ANA>: soporte" },
    ]);
  });

  it("tells the user privately when it cannot post in the channel", async () => {
    const { slack, llm, engagement } = setup();
    slack.failNextPost = new Error("not_in_channel");
    const privateReplies: string[] = [];

    await engagement.onCommand(command, async (text) => {
      privateReplies.push(text);
    });

    expect(privateReplies).toEqual([strings.commandCannotPost]);
    expect(llm.requests).toEqual([]);
  });
});

describe("target repo in a DM", () => {
  it("tells Claude to settle the repo before drafting", async () => {
    const { slack, llm, engagement } = setup();

    await engagement.onMessage(anaDms(slack, "100.1", "exportar pedidos"));

    expect(llm.requests[0]?.system).toMatch(/before (you )?propos/i);
  });

  it("asks for the repo instead of posting a draft without one", async () => {
    const { slack, llm, engagement } = setup();
    await engagement.onMessage(anaDms(slack, "100.1", "exportar pedidos"));
    llm.callToolNext("propose_draft", { ...draft, repo: "" });

    await engagement.onMessage(anaDms(slack, "100.3", "genera el ticket", "100.1"));

    expect(slack.posted.at(-1)).toEqual({
      channel: "D9",
      threadTs: "100.1",
      text: strings.askRepo,
    });
  });

  it("files a DM draft in the repo the conversation settled, end to end", async () => {
    const { slack, llm, github, engagement } = setup();
    llm.replyNext("¿En qué repo va el ticket?");
    await engagement.onMessage(anaDms(slack, "100.1", "exportar pedidos"));
    llm.callToolNext("propose_draft", draft);
    await engagement.onMessage(anaDms(slack, "100.3", "acme/shop", "100.1"));

    const posted = slack.posted.at(-1);
    expect(posted?.metadata?.event_payload).toMatchObject({ status: "draft", repo: "acme/shop" });
    expect(JSON.stringify(posted?.blocks)).toContain("acme/shop");

    await engagement.onCreate({
      channel: "D9",
      messageTs: "9000.000002",
      threadTs: "100.1",
      user: "U_ANA",
    });

    expect(github.issues).toMatchObject([{ repo: "acme/shop", title: draft.title }]);
    expect(github.issues[0]?.body).toContain("https://example.slack.com/archives/D9/p1001");
    expect(slack.posted.at(-1)?.text).toBe(
      strings.filedReply("https://github.com/acme/shop/issues/1", 1, true),
    );
  });
});
