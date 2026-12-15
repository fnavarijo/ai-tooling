import { describe, expect, it } from "vitest";
import { toConversation } from "./conversation.js";
import { DRAFT_EVENT_TYPE } from "./draft.js";
import type { ThreadMessage } from "./slack-port.js";

const BOT_ID = "B_BOT";
const options = { botId: BOT_ID, botUserId: "U_BOT" };

const user = (ts: string, text: string): ThreadMessage => ({ ts, user: "U_ANA", text });
const bot = (ts: string, text: string): ThreadMessage => ({ ts, botId: BOT_ID, text });
const draft = (
  ts: string,
  text: string,
  version: number,
  status: "draft" | "superseded" = "draft",
): ThreadMessage => ({
  ts,
  botId: BOT_ID,
  text,
  metadata: {
    eventType: DRAFT_EVENT_TYPE,
    payload: { status, repo: "acme/foody", language: "es", title: "T", version },
  },
});

/** A synthetic long thread: the opening request, then `rounds` question/answer rounds of 100-char messages. */
function longThread(rounds: number): ThreadMessage[] {
  const thread = [user("1", "opening request")];
  for (let i = 1; i <= rounds; i++) {
    thread.push(bot(`q${i}`, `question ${i} `.padEnd(100, "q")));
    thread.push(user(`a${i}`, `answer ${i} `.padEnd(100, "a")));
  }
  return thread;
}

const contents = (turns: ReturnType<typeof toConversation>) =>
  turns.map((t) => t.content).join("\n\n");

describe("toConversation with a context budget", () => {
  it("keeps the whole thread when it fits the budget", () => {
    const thread = longThread(3);
    expect(toConversation(thread, { ...options, budgetChars: 10_000 })).toEqual(
      toConversation(thread, options),
    );
  });

  it("drops the oldest messages first once the thread exceeds the budget", () => {
    // 20 rounds = 4,000+ chars; a 1,000-char budget leaves room for the opening and a few rounds.
    const turns = toConversation(longThread(20), { ...options, budgetChars: 1_000 });
    const text = contents(turns);

    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(text).toContain("answer 20 ");
    expect(text).toContain("question 17 ");
    expect(text).not.toContain("question 1 ");
    expect(text).not.toContain("answer 10 ");
  });

  it("always keeps the opening message, as the first user turn", () => {
    const turns = toConversation(longThread(20), { ...options, budgetChars: 1_000 });

    expect(turns[0]).toEqual({
      role: "user",
      content: expect.stringMatching(/^<@U_ANA>: opening request/),
    });
  });

  it("always keeps the latest draft while older drafts and rounds are dropped", () => {
    const thread = [
      ...longThread(5),
      draft("d1", "first draft ".padEnd(500, "1"), 1),
      ...longThread(10).slice(1),
      draft("d2", "second draft ".padEnd(500, "2"), 2),
      ...longThread(10).slice(1),
    ];
    const text = contents(toConversation(thread, { ...options, budgetChars: 1_200 }));

    expect(text).toContain("opening request");
    expect(text).toContain("second draft ");
    expect(text).not.toContain("first draft ");
    expect(text.length).toBeLessThanOrEqual(1_200);
  });

  it("keeps the latest non-superseded draft, not a superseded one posted after it", () => {
    const thread = [
      ...longThread(5),
      draft("d2", "current draft ".padEnd(500, "2"), 2),
      ...longThread(10).slice(1),
      // Out of order on purpose: a superseded draft later in the thread is not the current one.
      draft("d1", "old draft ".padEnd(500, "1"), 1, "superseded"),
      ...longThread(10).slice(1),
    ];
    const text = contents(toConversation(thread, { ...options, budgetChars: 1_200 }));

    expect(text).toContain("current draft ");
    expect(text).not.toContain("old draft ");
  });

  it("keeps the opening, the latest draft and the newest message even when they alone exceed the budget", () => {
    const thread = [
      user("1", "opening request ".padEnd(800, "o")),
      bot("q1", "question"),
      draft("d1", "the draft ".padEnd(800, "d"), 1),
      user("a1", "older answer"),
      user("a2", "newest answer"),
    ];
    const turns = toConversation(thread, { ...options, budgetChars: 100 });

    // The newest message is what the bot is answering; without it the turn would end on the assistant.
    expect(turns).toEqual([
      { role: "user", content: expect.stringContaining("opening request") },
      { role: "assistant", content: expect.stringContaining("the draft") },
      { role: "user", content: "<@U_ANA>: newest answer" },
    ]);
  });
});
