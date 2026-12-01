import { describe, expect, it } from "vitest";
import { type DraftInput, proposeDraftTool } from "./draft.js";
import { createEngagement, type Logger } from "./engagement.js";
import { FakeGithub } from "./fake-github.js";
import { FakeLlm } from "./fake-llm.js";
import { FakeSlack } from "./fake-slack.js";
import { strings } from "./strings.js";

const BOT_ID = "B_BOT";
const BOT_USER_ID = "U_BOT";

const silentLog: Logger = { info() {}, error() {} };

function setup(slack = new FakeSlack(BOT_ID)) {
  const llm = new FakeLlm();
  const engagement = createEngagement({
    slack,
    llm,
    github: new FakeGithub(),
    log: silentLog,
    botId: BOT_ID,
    botUserId: BOT_USER_ID,
    skill: { name: "grilling", systemPrompt: "PROMPT", model: "claude-opus-5-5", effort: "high" },
    repos: {
      channelDefaults: { C1: "acme/foody", C2: "acme/docs" },
      languages: { "acme/docs": "en" },
    },
  });
  return { slack, llm, engagement };
}

function userSays(slack: FakeSlack, channel: string, threadTs: string, ts: string, text: string) {
  slack.seed(channel, threadTs, { ts, user: "U_ANA", text });
  return { channel, ts, text, ...(ts === threadTs ? {} : { threadTs }) };
}

const draft: DraftInput = {
  title: "Exportar pedidos a CSV",
  repo: "",
  context: "Soporte copia los pedidos a mano.",
  requirements: ["Exportar pedidos filtrados"],
  acceptance_criteria: ["Se descarga un CSV"],
  out_of_scope: ["Excel"],
  decisions: [{ decision: "Solo CSV", reason: "lo leen todas las herramientas" }],
  open_questions: [],
};

/** Starts a thread and lets the bot ask its first round. */
async function grillingThread(channel = "C1") {
  const ctx = setup();
  await ctx.engagement.onMention(
    userSays(ctx.slack, channel, "100.1", "100.1", `<@${BOT_USER_ID}> exportar pedidos`),
  );
  return ctx;
}

describe("drafting", () => {
  it("offers Claude the strict propose_draft tool", async () => {
    const { llm } = await grillingThread();

    expect(llm.requests[0]?.tools).toEqual([proposeDraftTool]);
    expect(llm.requests[0]?.tool_choice).toEqual({ type: "auto" });
  });

  it("tells Claude the channel's default repo and its issue language", async () => {
    const inFoody = await grillingThread("C1");
    const inDocs = await grillingThread("C2");
    const inDm = await grillingThread("D9");

    expect(inFoody.llm.requests[0]?.system).toMatch(/^PROMPT\n/);
    expect(inFoody.llm.requests[0]?.system).toContain("acme/foody");
    expect(inFoody.llm.requests[0]?.system).toContain("Spanish");
    expect(inDocs.llm.requests[0]?.system).toContain("acme/docs");
    expect(inDocs.llm.requests[0]?.system).toContain("English");
    expect(inDm.llm.requests[0]?.system).toMatch(/no default repo/i);
  });

  it("posts the proposed draft as a preview with its body in text and its state in metadata", async () => {
    const { slack, llm, engagement } = await grillingThread();
    llm.callToolNext("propose_draft", draft);

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "1. sí 2. sí"));

    const posted = slack.posted.at(-1);
    expect(posted?.threadTs).toBe("100.1");
    expect(posted?.text).toMatch(/^## Contexto \/ Problema\nSoporte copia los pedidos a mano\./);
    expect(posted?.text).toMatch(
      /\n---\nOrigen: https:\/\/example\.slack\.com\/archives\/C1\/p1001$/,
    );
    expect(posted?.metadata).toEqual({
      event_type: "requirements_draft",
      event_payload: {
        status: "draft",
        repo: "acme/foody",
        language: "es",
        title: "Exportar pedidos a CSV",
        version: 1,
      },
    });
    expect(JSON.stringify(posted?.blocks)).toContain("acme/foody");
  });

  it("uses the model's repo where the channel has no default, and the repo's issue language", async () => {
    const { slack, llm, engagement } = await grillingThread("D9");
    llm.callToolNext("propose_draft", { ...draft, repo: "acme/docs" });

    await engagement.onMessage(userSays(slack, "D9", "100.1", "100.3", "listo"));

    expect(slack.posted.at(-1)?.metadata?.event_payload).toMatchObject({
      repo: "acme/docs",
      language: "en",
    });
    expect(slack.posted.at(-1)?.text).toMatch(/^## Context \/ Problem/);
  });

  it("numbers each new draft in the thread", async () => {
    const { slack, llm, engagement } = await grillingThread();
    llm.callToolNext("propose_draft", draft);
    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "listo"));
    llm.callToolNext("propose_draft", { ...draft, title: "Exportar pedidos" });

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.5", "cambia el título"));

    expect(slack.posted.at(-1)?.metadata?.event_payload).toMatchObject({
      title: "Exportar pedidos",
      version: 2,
    });
  });

  it("does not insist on a draft when nobody asked for one", async () => {
    const { slack, llm, engagement } = await grillingThread();
    llm.replyNext("*3. ¿Formato?*");

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "1. sí"));

    expect(llm.requests).toHaveLength(2);
    expect(slack.posted.at(-1)?.text).toBe("*3. ¿Formato?*");
  });

  describe("forced early with a phrase like “genera el ticket”", () => {
    it("re-prompts once when Claude answers in text, and lists unresolved points as open questions", async () => {
      const { slack, llm, engagement } = await grillingThread();
      llm.replyNext("Antes, *3. ¿Formato?*");
      llm.callToolNext("propose_draft", { ...draft, open_questions: ["¿Formato del archivo?"] });

      await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "ya, genera el ticket"));

      expect(llm.requests).toHaveLength(3);
      const reprompt = llm.requests[2]?.messages.at(-1);
      expect(reprompt?.role).toBe("user");
      expect(String(reprompt?.content)).toContain("propose_draft");
      expect(String(reprompt?.content)).toContain("open_questions");
      const posted = slack.posted.at(-1);
      expect(posted?.metadata?.event_type).toBe("requirements_draft");
      expect(posted?.text).toContain("## Preguntas abiertas\n- ¿Formato del archivo?");
      expect(slack.posted.map((p) => p.text)).not.toContain("Antes, *3. ¿Formato?*");
    });

    it("does not treat an opening request about tickets as asking for the draft", async () => {
      const { slack, llm, engagement } = setup();

      await engagement.onMention(
        userSays(
          slack,
          "C1",
          "100.1",
          "100.1",
          `<@${BOT_USER_ID}> cuando un cliente crea un ticket de soporte, avisar al equipo`,
        ),
      );

      expect(llm.requests).toHaveLength(1);
      expect(slack.posted.at(-1)?.text).toBe("respuesta 1");
    });

    it("does not insist on “hace falta un ticket”", async () => {
      const { slack, llm, engagement } = await grillingThread();

      await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "hace falta un ticket"));

      expect(llm.requests).toHaveLength(2);
    });

    it.each([
      "genera el ticket",
      "Genera el ticket ya",
      "crea el issue por favor",
      "hazme el borrador",
      "generate the ticket",
    ])("recognises “%s”", async (phrase) => {
      const { slack, llm, engagement } = await grillingThread();
      llm.replyNext("una pregunta más");

      await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", phrase));

      expect(llm.requests).toHaveLength(3);
    });
  });

  describe("Cancelar", () => {
    async function draftedThread() {
      const ctx = await grillingThread();
      ctx.llm.callToolNext("propose_draft", draft);
      await ctx.engagement.onMessage(userSays(ctx.slack, "C1", "100.1", "100.3", "listo"));
      const draftTs = "9000.000002";
      expect(ctx.slack.posted.at(-1)?.metadata).toBeDefined();
      return { ...ctx, draftTs };
    }

    it("marks the draft cancelled, removes its buttons and acknowledges in the thread", async () => {
      const { slack, engagement, draftTs } = await draftedThread();

      await engagement.onCancel({ channel: "C1", messageTs: draftTs, user: "U_LUIS" });

      const update = slack.updated.at(-1);
      expect(update).toMatchObject({
        channel: "C1",
        ts: draftTs,
        metadata: {
          event_type: "requirements_draft",
          event_payload: {
            status: "cancelled",
            repo: "acme/foody",
            language: "es",
            title: "Exportar pedidos a CSV",
            version: 1,
          },
        },
      });
      expect(update?.text).toBe(slack.posted[1]?.text);
      expect(update?.blocks.some((b) => b.type === "actions")).toBe(false);
      expect(JSON.stringify(update?.blocks)).toContain(strings.cancelledNote("U_LUIS"));
      expect(slack.posted.at(-1)).toEqual({
        channel: "C1",
        threadTs: "100.1",
        text: strings.cancelledReply,
      });
    });

    it("stops engaging in the thread, even after a restart", async () => {
      const { slack, llm, engagement, draftTs } = await draftedThread();
      await engagement.onCancel({ channel: "C1", messageTs: draftTs, user: "U_LUIS" });
      const posts = slack.posted.length;
      const calls = llm.requests.length;

      await engagement.onMessage(userSays(slack, "C1", "100.1", "100.9", "una cosa más"));
      await engagement.onMention(
        userSays(slack, "C1", "100.1", "101.0", `<@${BOT_USER_ID}> ¿sigues?`),
      );
      const restarted = setup(slack);
      await restarted.engagement.onMessage(userSays(slack, "C1", "100.1", "101.1", "¿hola?"));

      expect(slack.posted).toHaveLength(posts);
      expect(llm.requests).toHaveLength(calls);
      expect(restarted.llm.requests).toHaveLength(0);
    });

    it("does nothing for a draft that is already closed or a message that is not a draft", async () => {
      const { slack, engagement, draftTs } = await draftedThread();
      await engagement.onCancel({ channel: "C1", messageTs: draftTs, user: "U_LUIS" });

      await engagement.onCancel({ channel: "C1", messageTs: draftTs, user: "U_LUIS" });
      await engagement.onCancel({ channel: "C1", messageTs: "9000.000001", user: "U_LUIS" });
      await engagement.onCancel({ channel: "C1", messageTs: "1.1", user: "U_LUIS" });

      expect(slack.updated).toHaveLength(1);
      expect(slack.posted.filter((p) => p.text === strings.cancelledReply)).toHaveLength(1);
    });
  });
});
