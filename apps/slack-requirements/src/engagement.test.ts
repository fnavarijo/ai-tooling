import { describe, expect, it } from "vitest";
import { createEngagement } from "./engagement.js";
import { FakeSlack } from "./fake-slack.js";
import { strings } from "./strings.js";

const BOT_ID = "B_BOT";
const BOT_USER_ID = "U_BOT";

function setup() {
  const slack = new FakeSlack(BOT_ID);
  const engagement = createEngagement({ slack, botId: BOT_ID, botUserId: BOT_USER_ID });
  return { slack, engagement };
}

describe("engagement", () => {
  it("replies to a top-level mention in a thread under the mention", async () => {
    const { slack, engagement } = setup();

    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });

    expect(slack.posted).toEqual([{ channel: "C1", threadTs: "100.1", text: strings.greeting }]);
  });

  it("replies to a follow-up without a mention once the bot is engaged in the thread", async () => {
    const { slack, engagement } = setup();
    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });

    await engagement.onMessage({ channel: "C1", ts: "100.2", threadTs: "100.1", text: "más info" });

    expect(slack.posted).toHaveLength(2);
    expect(slack.posted[1]).toEqual({ channel: "C1", threadTs: "100.1", text: strings.followUp });
  });

  it("ignores replies in threads the bot never posted in", async () => {
    const { slack, engagement } = setup();
    slack.seed("C1", "200.1", { ts: "200.1", user: "U_ANA", text: "hilo ajeno" });

    await engagement.onMessage({
      channel: "C1",
      ts: "200.2",
      threadTs: "200.1",
      text: "respuesta",
    });

    expect(slack.posted).toEqual([]);
  });

  it("recognises a thread it posted in before a restart by reading the thread", async () => {
    const { slack, engagement } = setup();
    slack.seed("C1", "300.1", { ts: "300.1", user: "U_ANA", text: "<@U_BOT> hola" });
    slack.seed("C1", "300.1", { ts: "300.2", botId: BOT_ID, text: strings.greeting });

    await engagement.onMessage({ channel: "C1", ts: "300.3", threadTs: "300.1", text: "sigo" });

    expect(slack.posted).toEqual([{ channel: "C1", threadTs: "300.1", text: strings.followUp }]);
  });

  it("does not read the thread again once it knows the bot is engaged", async () => {
    const { slack, engagement } = setup();
    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });

    await engagement.onMessage({ channel: "C1", ts: "100.2", threadTs: "100.1", text: "uno" });
    await engagement.onMessage({ channel: "C1", ts: "100.3", threadTs: "100.1", text: "dos" });

    expect(slack.threadReads).toEqual([]);
  });

  it("ignores top-level channel messages without a mention", async () => {
    const { slack, engagement } = setup();

    await engagement.onMessage({ channel: "C1", ts: "400.1", text: "hola a todos" });

    expect(slack.posted).toEqual([]);
    expect(slack.threadReads).toEqual([]);
  });

  it("leaves messages that mention the bot to the mention handler, so they get one reply", async () => {
    const { slack, engagement } = setup();
    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });

    await engagement.onMessage({
      channel: "C1",
      ts: "100.2",
      threadTs: "100.1",
      text: `<@${BOT_USER_ID}> otra vez`,
    });

    expect(slack.posted).toHaveLength(1);
  });

  it("ignores bot messages and messages with a subtype in an engaged thread", async () => {
    const { slack, engagement } = setup();
    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });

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
    const { slack, engagement } = setup();
    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });
    const releaseFirst = slack.holdNextPost();

    const first = engagement.onMessage({
      channel: "C1",
      ts: "100.2",
      threadTs: "100.1",
      text: "a",
    });
    const second = engagement.onMessage({
      channel: "C1",
      ts: "100.3",
      threadTs: "100.1",
      text: "b",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    // The second message must not have overtaken the first, whose reply is still held.
    expect(slack.posted).toHaveLength(1);
    releaseFirst();
    await Promise.all([first, second]);
    expect(slack.posted.map((p) => p.text)).toEqual([
      strings.greeting,
      strings.followUp,
      strings.followUp,
    ]);
  });

  it("does not hold up other threads while one thread is busy", async () => {
    const { slack, engagement } = setup();
    slack.holdNextPost();

    void engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> uno` });
    await engagement.onMention({ channel: "C1", ts: "500.1", text: `<@${BOT_USER_ID}> dos` });

    expect(slack.posted).toEqual([{ channel: "C1", threadTs: "500.1", text: strings.greeting }]);
  });

  it("posts a short Spanish error in the thread when handling fails, and keeps going", async () => {
    const { slack, engagement } = setup();
    slack.failNextPost = new Error("boom");

    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> hola` });
    await engagement.onMention({ channel: "C1", ts: "100.1", text: `<@${BOT_USER_ID}> otra` });

    expect(slack.posted.map((p) => p.text)).toEqual([strings.genericError, strings.greeting]);
  });
});
