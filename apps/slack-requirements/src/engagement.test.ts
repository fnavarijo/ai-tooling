import { describe, expect, it } from "vitest";
import { createEngagement, type EngagementDeps, type Logger } from "./engagement.js";
import { FakeGithub } from "./fake-github.js";
import { FakeLlm } from "./fake-llm.js";
import { FakeSlack } from "./fake-slack.js";
import { strings } from "./strings.js";

const BOT_ID = "B_BOT";
const BOT_USER_ID = "U_BOT";

class RecordingLogger implements Logger {
  readonly infos: Array<{ details: Record<string, unknown>; message: string }> = [];
  readonly errors: Array<{ details: Record<string, unknown>; message: string }> = [];
  info(details: Record<string, unknown>, message: string): void {
    this.infos.push({ details, message });
  }
  error(details: Record<string, unknown>, message: string): void {
    this.errors.push({ details, message });
  }
}

function setup(overrides: Partial<EngagementDeps> = {}) {
  const slack = new FakeSlack(BOT_ID);
  const llm = new FakeLlm();
  const log = new RecordingLogger();
  const engagement = createEngagement({
    slack,
    llm,
    github: new FakeGithub(),
    log,
    botId: BOT_ID,
    botUserId: BOT_USER_ID,
    skill: {
      name: "grilling",
      systemPrompt: "GRILLING PROMPT",
      model: "claude-opus-5-5",
      effort: "high",
    },
    repos: { channelDefaults: {}, languages: {} },
    ...overrides,
  });
  return { slack, llm, log, engagement };
}

/** Simulates a user posting in a thread: the message lands in Slack, then the event arrives. */
function userSays(slack: FakeSlack, channel: string, threadTs: string, ts: string, text: string) {
  slack.seed(channel, threadTs, { ts, user: "U_ANA", text });
  return { channel, ts, text, ...(ts === threadTs ? {} : { threadTs }) };
}

describe("engagement", () => {
  it("answers a top-level mention in its thread with Claude's reply", async () => {
    const { slack, llm, engagement } = setup();
    llm.replyNext("*1. ¿Quién lo usa?*");

    await engagement.onMention(
      userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> exportar pedidos`),
    );

    expect(slack.posted).toEqual([
      { channel: "C1", threadTs: "100.1", text: "*1. ¿Quién lo usa?*" },
    ]);
  });

  it("sends Claude the skill prompt, model, effort and the thread without the bot mention", async () => {
    const { slack, llm, engagement } = setup();

    await engagement.onMention(
      userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> exportar pedidos`),
    );

    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]).toMatchObject({
      model: "claude-opus-5-5",
      system: expect.stringMatching(/^GRILLING PROMPT\n/),
      output_config: { effort: "high" },
      messages: [{ role: "user", content: "<@U_ANA>: exportar pedidos" }],
    });
  });

  it("rebuilds the whole conversation from the thread on every turn", async () => {
    const { slack, llm, engagement } = setup();
    await engagement.onMention(
      userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> exportar pedidos`),
    );

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "1. sí"));

    expect(slack.posted.map((p) => p.text)).toEqual(["respuesta 1", "respuesta 2"]);
    expect(llm.requests[1]?.messages).toEqual([
      { role: "user", content: "<@U_ANA>: exportar pedidos" },
      { role: "assistant", content: "respuesta 1" },
      { role: "user", content: "<@U_ANA>: 1. sí" },
    ]);
  });

  it("merges consecutive messages from people into one user turn", async () => {
    const { slack, llm, engagement } = setup();
    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));
    slack.seed("C1", "100.1", { ts: "100.3", user: "U_LUIS", text: "yo también opino" });

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.4", "1. sí"));

    expect(llm.requests[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: "<@U_LUIS>: yo también opino\n\n<@U_ANA>: 1. sí",
    });
  });

  it("includes the triggering message even if Slack does not return it yet", async () => {
    const { llm, engagement } = setup();

    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });

    expect(llm.requests[0]?.messages).toEqual([{ role: "user", content: "hola" }]);
  });

  it("trims a thread over the context budget, keeping the opening and the newest messages", async () => {
    const { slack, llm, engagement } = setup({ contextBudgetChars: 300 });
    slack.seed("C1", "100.1", {
      ts: "100.1",
      user: "U_ANA",
      text: `<@${BOT_USER_ID}> exportar pedidos`,
    });
    for (let i = 1; i <= 10; i++) {
      slack.seed("C1", "100.1", {
        ts: `101.${i}`,
        botId: BOT_ID,
        text: `pregunta ${i} `.padEnd(60, "?"),
      });
      slack.seed("C1", "100.1", { ts: `102.${i}`, user: "U_ANA", text: `respuesta ${i}` });
    }

    await engagement.onMessage(userSays(slack, "C1", "100.1", "103.1", "última"));

    const messages = llm.requests[0]?.messages ?? [];
    const sent = messages.map((m) => m.content).join("\n\n");
    expect(messages[0]).toEqual({ role: "user", content: "<@U_ANA>: exportar pedidos" });
    expect(messages.at(-1)).toEqual({ role: "user", content: expect.stringMatching(/última$/) });
    expect(sent.length).toBeLessThanOrEqual(300);
    expect(sent).not.toContain("pregunta 1 ");
  });

  it("leaves the bot's own error notices out of the conversation", async () => {
    const { slack, llm, engagement } = setup();
    slack.seed("C1", "100.1", { ts: "100.1", user: "U_ANA", text: `<@${BOT_USER_ID}> hola` });
    slack.seed("C1", "100.1", { ts: "100.2", botId: BOT_ID, text: strings.genericError });

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "otra vez"));

    expect(llm.requests[0]?.messages).toEqual([
      { role: "user", content: "<@U_ANA>: hola\n\n<@U_ANA>: otra vez" },
    ]);
  });

  it("writes one log line per turn with thread, skill, model, tokens, latency and tool calls", async () => {
    const { slack, llm, log, engagement } = setup();
    llm.replyNext("¿Algo más?", { input: 1200, output: 80 });

    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));

    expect(log.infos).toHaveLength(1);
    expect(log.infos[0]?.details).toMatchObject({
      threadId: "C1:100.1",
      skill: "grilling",
      model: "claude-opus-5-5",
      inputTokens: 1200,
      outputTokens: 80,
      toolCalls: [],
    });
    expect(log.infos[0]?.details.latencyMs).toEqual(expect.any(Number));
  });

  it("ignores replies in threads the bot never posted in", async () => {
    const { slack, llm, engagement } = setup();
    slack.seed("C1", "200.1", { ts: "200.1", user: "U_ANA", text: "hilo ajeno" });

    await engagement.onMessage(userSays(slack, "C1", "200.1", "200.2", "respuesta"));

    expect(slack.posted).toEqual([]);
    expect(llm.requests).toEqual([]);
  });

  it("recognises a thread it posted in before a restart", async () => {
    const { slack, engagement } = setup();
    slack.seed("C1", "300.1", { ts: "300.1", user: "U_ANA", text: "<@U_BOT> hola" });
    slack.seed("C1", "300.1", { ts: "300.2", botId: BOT_ID, text: "*1. ¿Quién?*" });

    await engagement.onMessage(userSays(slack, "C1", "300.1", "300.3", "sigo"));

    expect(slack.posted).toEqual([{ channel: "C1", threadTs: "300.1", text: "respuesta 1" }]);
  });

  it("reads the thread once per turn", async () => {
    const { slack, engagement } = setup();
    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.2", "uno"));
    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "dos"));

    expect(slack.threadReads).toEqual(["C1:100.1", "C1:100.1", "C1:100.1"]);
  });

  it("ignores top-level channel messages without a mention", async () => {
    const { slack, engagement } = setup();

    await engagement.onMessage({ channel: "C1", ts: "400.1", text: "hola a todos" });

    expect(slack.posted).toEqual([]);
    expect(slack.threadReads).toEqual([]);
  });

  it("leaves messages that mention the bot to the mention handler, so they get one reply", async () => {
    const { slack, engagement } = setup();
    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));

    await engagement.onMessage(
      userSays(slack, "C1", "100.1", "100.2", `<@${BOT_USER_ID}> otra vez`),
    );

    expect(slack.posted).toHaveLength(1);
  });

  it("ignores bot messages and messages with a subtype in an engaged thread", async () => {
    const { slack, engagement } = setup();
    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));

    await engagement.onMessage({
      channel: "C1",
      ts: "100.2",
      threadTs: "100.1",
      text: "eco",
      botId: BOT_ID,
    });
    await engagement.onMessage({
      channel: "C1",
      ts: "100.3",
      threadTs: "100.1",
      text: "editado",
      subtype: "message_changed",
    });

    expect(slack.posted).toHaveLength(1);
  });

  it("handles messages in the same thread one at a time, in arrival order", async () => {
    const { slack, llm, engagement } = setup();
    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));
    const releaseFirst = slack.holdNextPost();

    const first = engagement.onMessage(userSays(slack, "C1", "100.1", "100.2", "a"));
    const second = engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "b"));
    await new Promise((resolve) => setTimeout(resolve, 10));

    // The second message must not have overtaken the first, whose reply is still held.
    expect(slack.posted).toHaveLength(1);
    releaseFirst();
    await Promise.all([first, second]);
    // Both messages were already in the thread, so the first reply answered both;
    // the second turn finds nothing new to answer and stays quiet.
    expect(slack.posted.map((p) => p.text)).toEqual(["respuesta 1", "respuesta 2"]);
    expect(llm.requests[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: "<@U_ANA>: a\n\n<@U_ANA>: b",
    });
  });

  it("stays quiet when the bot already has the last word in the thread", async () => {
    const { slack, llm, engagement } = setup();
    slack.seed("C1", "100.1", { ts: "100.1", user: "U_ANA", text: `<@${BOT_USER_ID}> hola` });
    slack.seed("C1", "100.1", { ts: "100.2", user: "U_ANA", text: "detalle" });
    slack.seed("C1", "100.1", { ts: "100.3", botId: BOT_ID, text: "*1. ¿Quién?*" });

    await engagement.onMessage({ channel: "C1", ts: "100.2", threadTs: "100.1", text: "detalle" });

    expect(slack.posted).toEqual([]);
    expect(llm.requests).toEqual([]);
  });

  it("does not hold up other threads while one thread is busy", async () => {
    const { slack, engagement } = setup();
    slack.holdNextPost();

    void engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> uno`));
    await engagement.onMention(userSays(slack, "C1", "500.1", "500.1", `<@${BOT_USER_ID}> dos`));

    expect(slack.posted).toEqual([{ channel: "C1", threadTs: "500.1", text: "respuesta 2" }]);
  });

  it("shows a short Spanish error in the thread when Claude fails, logs it, and keeps going", async () => {
    const { slack, llm, log, engagement } = setup();
    llm.failNext(new Error("overloaded"));

    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));
    await engagement.onMention(userSays(slack, "C1", "100.1", "100.2", `<@${BOT_USER_ID}> otra`));

    expect(slack.posted.map((p) => p.text)).toEqual([strings.genericError, "respuesta 1"]);
    expect(log.errors).toHaveLength(1);
    expect(log.errors[0]?.details).toMatchObject({ threadId: "C1:100.1" });
    expect(String(log.errors[0]?.details.err)).toContain("overloaded");
    expect(log.infos[0]?.details).toMatchObject({
      threadId: "C1:100.1",
      skill: "grilling",
      model: "claude-opus-5-5",
      outcome: "error",
      inputTokens: 0,
      outputTokens: 0,
      toolCalls: [],
    });
  });

  it("shows the error instead of an empty or unusable reply", async () => {
    const { slack, llm, log, engagement } = setup();
    llm.replyNext("", { stopReason: "refusal" });
    llm.replyNext("Pregunta cortada", { stopReason: "max_tokens" });
    llm.replyNext("");

    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> uno`));
    await engagement.onMention(userSays(slack, "C1", "200.1", "200.1", `<@${BOT_USER_ID}> dos`));
    await engagement.onMention(userSays(slack, "C1", "300.1", "300.1", `<@${BOT_USER_ID}> tres`));

    expect(slack.posted.map((p) => p.text)).toEqual([
      strings.genericError,
      strings.genericError,
      strings.genericError,
    ]);
    expect(log.infos.map((l) => l.details.outcome)).toEqual(["refusal", "max_tokens", "reply"]);
    expect(log.errors).toHaveLength(3);
  });

  it("shows the error when posting the reply fails", async () => {
    const { slack, engagement } = setup();
    slack.failNextPost = new Error("boom");

    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", `<@${BOT_USER_ID}> hola`));

    expect(slack.posted.map((p) => p.text)).toEqual([strings.genericError]);
  });
});
