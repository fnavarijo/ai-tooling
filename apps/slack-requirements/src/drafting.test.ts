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

function setup(slack = new FakeSlack(BOT_ID), github = new FakeGithub()) {
  const llm = new FakeLlm();
  const engagement = createEngagement({
    slack,
    llm,
    github,
    log: silentLog,
    botId: BOT_ID,
    botUserId: BOT_USER_ID,
    skill: { name: "grilling", systemPrompt: "PROMPT", model: "claude-opus-5-5", effort: "high" },
    repos: {
      channelDefaults: { C1: "acme/foody", C2: "acme/docs" },
      languages: { "acme/docs": "en" },
    },
  });
  return { slack, llm, github, engagement };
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

  it("lists the repos the App can access, each with its issue language, and when to switch", async () => {
    const inFoody = await grillingThread("C1");
    const inDm = await grillingThread("D9");

    for (const { llm } of [inFoody, inDm]) {
      const system = llm.requests[0]?.system ?? "";
      expect(system).toContain("acme/docs (English)");
      expect(system).toContain("acme/foody (Spanish)");
    }
    expect(inFoody.llm.requests[0]?.system).toMatch(/default.*acme\/foody/i);
    expect(inFoody.llm.requests[0]?.system).toMatch(/clearly/i);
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

  it("files the body exactly as drafted, through Slack's escaping and link rewriting", async () => {
    const { slack, llm, github, engagement } = await grillingThread();
    const context =
      "Usa &lt; tal cual, <b>negrita</b>, ver https://acme.dev/pedidos?a=1&b=2 y a < b & c";
    llm.callToolNext("propose_draft", { ...draft, context });
    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "listo"));

    await engagement.onCreate({
      channel: "C1",
      messageTs: "9000.000002",
      threadTs: "100.1",
      user: "U_ANA",
    });

    const body = github.issues[0]?.body;
    expect(body?.startsWith(`## Contexto / Problema\n${context}\n`)).toBe(true);
    expect(body).toMatch(/\n---\nOrigen: https:\/\/example\.slack\.com\/archives\/C1\/p1001$/);
  });

  it("shows Claude a later draft's body exactly as drafted", async () => {
    const { slack, llm, engagement } = await grillingThread();
    const context = "Ver https://acme.dev y a < b & c";
    llm.callToolNext("propose_draft", { ...draft, context });
    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "listo"));

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.5", "una duda"));

    const sent = String(llm.requests.at(-1)?.messages.at(-2)?.content);
    expect(sent).toContain(context);
    expect(sent).toContain("Origen: https://example.slack.com/archives/C1/p1001");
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

  it("switches from the channel default to another allowlisted repo the model picked, in that repo's language", async () => {
    const { slack, llm, engagement } = await grillingThread("C1");
    llm.callToolNext("propose_draft", { ...draft, repo: "acme/docs" });

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "es para la documentación"));

    expect(slack.posted.at(-1)?.metadata?.event_payload).toMatchObject({
      repo: "acme/docs",
      language: "en",
    });
    expect(slack.posted.at(-1)?.text).toMatch(/^## Context \/ Problem/);
  });

  it("keeps the channel default when the model picks a repo the App cannot access, and says so", async () => {
    const { slack, llm, engagement } = await grillingThread("C1");
    llm.callToolNext("propose_draft", { ...draft, repo: "acme/secret" });

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "listo"));

    const posted = slack.posted.at(-1);
    expect(posted?.metadata?.event_payload).toMatchObject({ repo: "acme/foody", language: "es" });
    expect(JSON.stringify(posted?.blocks)).toContain(
      strings.repoNotAllowedInDraft("acme/secret", ["acme/docs", "acme/foody"]),
    );
  });

  it("asks for the repo in a DM instead of drafting when the model picks one the App cannot access", async () => {
    const { slack, llm, engagement } = await grillingThread("D9");
    llm.callToolNext("propose_draft", { ...draft, repo: "acme/secret" });

    await engagement.onMessage(userSays(slack, "D9", "100.1", "100.3", "es para acme/secret"));

    const posted = slack.posted.at(-1);
    expect(posted?.metadata).toBeUndefined();
    expect(posted?.text).toBe(
      strings.askRepoAfterRefusal("acme/secret", ["acme/docs", "acme/foody"]),
    );
  });

  it("asks for the repo instead of drafting when the channel default is one the App cannot access", async () => {
    const github = new FakeGithub();
    github.installedRepos = ["acme/docs"];
    const { slack, llm, engagement } = setup(new FakeSlack(BOT_ID), github);
    await engagement.onMention(userSays(slack, "C1", "100.1", "100.1", "exportar pedidos"));
    llm.callToolNext("propose_draft", draft);

    await engagement.onMessage(userSays(slack, "C1", "100.1", "100.3", "listo"));

    expect(slack.posted.at(-1)?.metadata).toBeUndefined();
    expect(slack.posted.at(-1)?.text).toBe(strings.askRepo);
  });

  it("stores the repo as GitHub spells it, and finds its language whatever the case", async () => {
    const { slack, llm, engagement } = await grillingThread("D9");
    llm.callToolNext("propose_draft", { ...draft, repo: "ACME/Docs" });

    await engagement.onMessage(userSays(slack, "D9", "100.1", "100.3", "listo"));

    expect(slack.posted.at(-1)?.metadata?.event_payload).toMatchObject({
      repo: "acme/docs",
      language: "en",
    });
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

      await engagement.onCancel({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });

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
      // Written back as Slack returned it: escaped, with the origin link rewritten.
      expect(update?.text).toContain("Origen: <https://example.slack.com/archives/C1/p1001>");
      expect(update?.blocks.some((b) => b.type === "actions")).toBe(false);
      expect(JSON.stringify(update?.blocks)).toContain(strings.cancelledNote("U_LUIS"));
      expect(slack.posted.at(-1)).toEqual({
        channel: "C1",
        threadTs: "100.1",
        text: strings.cancelledReply(false),
      });
    });

    it("stops engaging in the thread, even after a restart; a mention gets one hint to start anew", async () => {
      const { slack, llm, engagement, draftTs } = await draftedThread();
      await engagement.onCancel({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });
      const posts = slack.posted.length;
      const calls = llm.requests.length;

      await engagement.onMessage(userSays(slack, "C1", "100.1", "100.9", "una cosa más"));
      const restarted = setup(slack);
      await restarted.engagement.onMessage(userSays(slack, "C1", "100.1", "101.1", "¿hola?"));
      expect(slack.posted).toHaveLength(posts);

      await restarted.engagement.onMention(
        userSays(slack, "C1", "100.1", "101.2", `<@${BOT_USER_ID}> ¿sigues?`),
      );

      expect(slack.posted.slice(posts)).toEqual([
        { channel: "C1", threadTs: "100.1", text: strings.threadClosed(false) },
      ]);
      expect(strings.threadClosed(false)).toMatch(/mensaje nuevo/);
      expect(llm.requests).toHaveLength(calls);
      expect(restarted.llm.requests).toHaveLength(0);
    });

    it("in a DM, closes without asking to be mentioned, and hints the same way on a later reply", async () => {
      const ctx = setup();
      await ctx.engagement.onMessage({
        ...userSays(ctx.slack, "D9", "100.1", "100.1", "exportar"),
        channelType: "im",
      });
      ctx.llm.callToolNext("propose_draft", { ...draft, repo: "acme/foody" });
      await ctx.engagement.onMessage({
        ...userSays(ctx.slack, "D9", "100.1", "100.3", "acme/foody"),
        channelType: "im",
      });
      await ctx.engagement.onCancel({
        channel: "D9",
        messageTs: "9000.000002",
        threadTs: "100.1",
        user: "U_ANA",
      });
      await ctx.engagement.onMessage({
        ...userSays(ctx.slack, "D9", "100.1", "100.5", "¿sigues?"),
        channelType: "im",
      });

      expect(ctx.slack.posted.slice(-2).map((p) => p.text)).toEqual([
        strings.cancelledReply(true),
        strings.threadClosed(true),
      ]);
      for (const text of [
        strings.cancelledReply(true),
        strings.filedReply("https://github.com/acme/foody/issues/1", 1, true),
        strings.threadClosed(true),
      ]) {
        expect(text).not.toMatch(/menci[oó]n/i);
      }
    });

    it("does nothing for a draft that is already closed or a message that is not a draft", async () => {
      const { slack, engagement, draftTs } = await draftedThread();
      await engagement.onCancel({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });

      await engagement.onCancel({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });
      await engagement.onCancel({
        channel: "C1",
        messageTs: "9000.000001",
        threadTs: "100.1",
        user: "U_LUIS",
      });
      await engagement.onCancel({
        channel: "C1",
        messageTs: "1.1",
        threadTs: "100.1",
        user: "U_LUIS",
      });

      expect(slack.updated).toHaveLength(1);
      expect(slack.posted.filter((p) => p.text === strings.cancelledReply(false))).toHaveLength(1);
    });
  });
  describe("Revisar", () => {
    async function draftedThread() {
      const ctx = await grillingThread();
      ctx.llm.callToolNext("propose_draft", draft);
      await ctx.engagement.onMessage(userSays(ctx.slack, "C1", "100.1", "100.3", "listo"));
      const draftTs = "9000.000002";
      expect(ctx.slack.posted.at(-1)?.metadata?.event_type).toBe("requirements_draft");
      return { ...ctx, draftTs };
    }

    /** Clicks Revisar on `draftTs`, answers with `change`, and returns the draft posted for it. */
    async function revise(
      ctx: Awaited<ReturnType<typeof draftedThread>>,
      draftTs: string,
      change: string,
      ts: string,
    ) {
      await ctx.engagement.onRevise({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });
      await ctx.engagement.onMessage(userSays(ctx.slack, "C1", "100.1", ts, change));
      return ctx.slack.posted.at(-1);
    }

    it("asks in Spanish what to change, without calling Claude", async () => {
      const { slack, llm, engagement, draftTs } = await draftedThread();
      const calls = llm.requests.length;

      await engagement.onRevise({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });

      expect(slack.posted.at(-1)).toMatchObject({
        channel: "C1",
        threadTs: "100.1",
        text: strings.revisePrompt("U_LUIS"),
      });
      expect(strings.revisePrompt("U_LUIS")).toMatch(/qué quieres cambiar/i);
      expect(llm.requests).toHaveLength(calls);
    });

    it("turns the next message into an updated draft that shows Claude the current one", async () => {
      const ctx = await draftedThread();
      ctx.llm.callToolNext("propose_draft", { ...draft, title: "Exportar pedidos a Excel" });

      const posted = await revise(ctx, ctx.draftTs, "que sea Excel, no CSV", "100.5");

      expect(posted?.metadata?.event_payload).toMatchObject({
        status: "draft",
        title: "Exportar pedidos a Excel",
        version: 2,
      });
      const sent = JSON.stringify(ctx.llm.requests.at(-1)?.messages);
      expect(sent).toContain("Exportar pedidos a CSV");
      expect(sent).toContain("acme/foody");
      expect(sent).toContain("que sea Excel, no CSV");
    });

    it("insists once when Claude answers the change in text instead of drafting", async () => {
      const ctx = await draftedThread();
      ctx.llm.replyNext("¿Seguro?");
      ctx.llm.callToolNext("propose_draft", { ...draft, title: "Exportar pedidos a Excel" });
      const before = ctx.llm.requests.length;

      const posted = await revise(ctx, ctx.draftTs, "que sea Excel", "100.5");

      expect(ctx.llm.requests).toHaveLength(before + 2);
      const reprompt = ctx.llm.requests.at(-1)?.messages.at(-1);
      expect(reprompt?.role).toBe("user");
      expect(String(reprompt?.content)).toContain("propose_draft");
      expect(posted?.metadata?.event_payload).toMatchObject({ version: 2 });
    });

    it("lets Claude change the repo in a DM", async () => {
      const ctx = setup();
      await ctx.engagement.onMention(
        userSays(ctx.slack, "D9", "100.1", "100.1", `<@${BOT_USER_ID}> exportar`),
      );
      ctx.llm.callToolNext("propose_draft", { ...draft, repo: "acme/foody" });
      await ctx.engagement.onMessage(userSays(ctx.slack, "D9", "100.1", "100.3", "listo"));
      ctx.llm.callToolNext("propose_draft", { ...draft, repo: "acme/docs" });

      await ctx.engagement.onRevise({
        channel: "D9",
        messageTs: "9000.000002",
        threadTs: "100.1",
        user: "U_ANA",
      });
      await ctx.engagement.onMessage(
        userSays(ctx.slack, "D9", "100.1", "100.5", "es para acme/docs"),
      );

      expect(ctx.slack.posted.at(-1)?.metadata?.event_payload).toMatchObject({
        repo: "acme/docs",
        version: 2,
      });
    });

    it("lets the user change the repo away from the channel default", async () => {
      const ctx = await draftedThread();
      ctx.llm.callToolNext("propose_draft", { ...draft, repo: "acme/docs" });

      const posted = await revise(ctx, ctx.draftTs, "va en acme/docs", "100.5");

      expect(posted?.metadata?.event_payload).toMatchObject({
        repo: "acme/docs",
        language: "en",
        version: 2,
      });
    });

    it("replaces the previous draft: it loses its buttons and its metadata says superseded", async () => {
      const ctx = await draftedThread();
      ctx.llm.callToolNext("propose_draft", { ...draft, title: "Exportar pedidos a Excel" });

      await revise(ctx, ctx.draftTs, "que sea Excel", "100.5");

      const update = ctx.slack.updated.find((u) => u.ts === ctx.draftTs);
      expect(update?.metadata?.event_payload).toMatchObject({
        status: "superseded",
        title: "Exportar pedidos a CSV",
        version: 1,
      });
      expect(update?.blocks.some((b) => b.type === "actions")).toBe(false);
      expect(JSON.stringify(update?.blocks)).toContain(strings.supersededNote(2));
    });

    it("keeps the new draft, without an error, when marking the older one superseded fails", async () => {
      const ctx = await draftedThread();
      ctx.slack.failUpdate = (msg) => msg.metadata?.event_payload.status === "superseded";
      ctx.llm.callToolNext("propose_draft", { ...draft, title: "Exportar pedidos a Excel" });

      const posted = await revise(ctx, ctx.draftTs, "que sea Excel", "100.5");

      expect(posted?.metadata?.event_payload).toMatchObject({ status: "draft", version: 2 });
      expect(ctx.slack.posted.map((p) => p.text)).not.toContain(strings.genericError);
    });

    it("ignores Revisar and Cancelar on a replaced draft", async () => {
      const ctx = await draftedThread();
      ctx.llm.callToolNext("propose_draft", { ...draft, title: "Exportar pedidos a Excel" });
      await revise(ctx, ctx.draftTs, "que sea Excel", "100.5");
      const posts = ctx.slack.posted.length;
      const updates = ctx.slack.updated.length;

      await ctx.engagement.onRevise({
        channel: "C1",
        messageTs: ctx.draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });
      await ctx.engagement.onCancel({
        channel: "C1",
        messageTs: ctx.draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });

      expect(ctx.slack.posted).toHaveLength(posts);
      expect(ctx.slack.updated).toHaveLength(updates);
    });

    it("supports repeated revisions", async () => {
      const ctx = await draftedThread();
      ctx.llm.callToolNext("propose_draft", { ...draft, title: "v2" });
      await revise(ctx, ctx.draftTs, "cambio 1", "100.5");
      const secondTs = "9000.000004";
      ctx.llm.callToolNext("propose_draft", { ...draft, title: "v3" });

      const third = await revise(ctx, secondTs, "cambio 2", "100.7");

      expect(third?.metadata?.event_payload).toMatchObject({ title: "v3", version: 3 });
      expect(
        ctx.slack.updated.find((u) => u.ts === secondTs)?.metadata?.event_payload,
      ).toMatchObject({ status: "superseded", title: "v2" });
      expect(JSON.stringify(ctx.llm.requests.at(-1)?.messages)).toContain("v2");
    });

    it("refuses Crear while a revision is unanswered, asking for the change first", async () => {
      const { slack, github, engagement, draftTs } = await draftedThread();
      await engagement.onRevise({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });
      const updates = slack.updated.length;

      await engagement.onCreate({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_ANA",
      });

      expect(github.issues).toHaveLength(0);
      expect(slack.updated).toHaveLength(updates);
      expect(slack.posted.at(-1)).toEqual({
        channel: "C1",
        threadTs: "100.1",
        text: strings.answerRevisionFirst,
      });
      expect(strings.answerRevisionFirst).toMatch(/cambiar/);
    });

    it("asks only once when Revisar is clicked twice", async () => {
      const { slack, engagement, draftTs } = await draftedThread();

      await engagement.onRevise({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_LUIS",
      });
      await engagement.onRevise({
        channel: "C1",
        messageTs: draftTs,
        threadTs: "100.1",
        user: "U_ANA",
      });

      const prompts = [strings.revisePrompt("U_LUIS"), strings.revisePrompt("U_ANA")];
      expect(slack.posted.filter((p) => prompts.includes(p.text))).toHaveLength(1);
    });
  });
});
