import { describe, expect, it } from "vitest";
import { DRAFT_EVENT_TYPE, type DraftState } from "./draft.js";
import { createEngagement, type Logger } from "./engagement.js";
import { FakeGithub } from "./fake-github.js";
import { FakeLlm } from "./fake-llm.js";
import { FakeSlack } from "./fake-slack.js";
import { strings } from "./strings.js";

const BOT_ID = "B_BOT";
const BOT_USER_ID = "U_BOT";
const DRAFT_TS = "100.5";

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
    repos: { channelDefaults: { C1: "acme/foody" }, languages: {} },
  });
  return { slack, llm, github, engagement };
}

/**
 * A thread Ana opened, with a bot round and a draft, as Slack returns it: the body in `text`
 * with `&`, `<` and `>` escaped, the flat state in metadata.
 */
function draftedThread(state: Partial<DraftState> = {}) {
  const ctx = setup();
  ctx.slack.seed("C1", "100.1", { ts: "100.1", user: "U_ANA", text: "exportar pedidos" });
  ctx.slack.seed("C1", "100.1", { ts: "100.2", botId: BOT_ID, text: "1. ¿Qué formato?" });
  ctx.slack.seed("C1", "100.1", {
    ts: DRAFT_TS,
    botId: BOT_ID,
    text: "## Contexto / Problema\nSoporte &amp; ventas copian &lt;pedidos&gt; a mano.",
    metadata: {
      eventType: DRAFT_EVENT_TYPE,
      payload: {
        status: "draft",
        repo: "acme/foody",
        language: "es",
        title: "Exportar pedidos a CSV",
        version: 1,
        ...state,
      },
    },
  });
  return ctx;
}

const click = { channel: "C1", messageTs: DRAFT_TS, threadTs: "100.1", user: "U_LUIS" };

describe("Crear", () => {
  it("files the draft in its repo with the requirements label and no assignee", async () => {
    const { github, engagement } = draftedThread();

    await engagement.onCreate(click);

    expect(github.issues).toEqual([
      {
        repo: "acme/foody",
        title: "Exportar pedidos a CSV",
        body: "## Contexto / Problema\nSoporte & ventas copian <pedidos> a mano.",
        labels: ["requirements"],
        number: 1,
        url: "https://github.com/acme/foody/issues/1",
      },
    ]);
  });

  it("creates the requirements label when the repo lacks it, and reuses an existing one", async () => {
    const missing = draftedThread();
    await missing.engagement.onCreate(click);
    const existing = draftedThread();
    existing.github.seedLabel("acme/foody", "requirements");
    await existing.engagement.onCreate(click);

    expect(missing.github.createdLabels).toEqual([
      {
        repo: "acme/foody",
        label: expect.objectContaining({ name: "requirements" }),
      },
    ]);
    expect(missing.github.issues[0]?.labels).toEqual(["requirements"]);
    expect(existing.github.createdLabels).toEqual([]);
    expect(existing.github.issues[0]?.labels).toEqual(["requirements"]);
  });

  it("replies with the issue link and marks the draft filed without buttons", async () => {
    const { slack, engagement } = draftedThread();

    await engagement.onCreate(click);

    const url = "https://github.com/acme/foody/issues/1";
    const update = slack.updated.at(-1);
    expect(update).toMatchObject({
      channel: "C1",
      ts: DRAFT_TS,
      // Written back exactly as Slack returned it, still escaped.
      text: "## Contexto / Problema\nSoporte &amp; ventas copian &lt;pedidos&gt; a mano.",
      metadata: {
        event_type: DRAFT_EVENT_TYPE,
        event_payload: {
          status: "filed",
          repo: "acme/foody",
          language: "es",
          title: "Exportar pedidos a CSV",
          version: 1,
        },
      },
    });
    expect(update?.blocks.some((b) => b.type === "actions")).toBe(false);
    expect(JSON.stringify(update?.blocks)).toContain(strings.filedNote("U_LUIS", url, 1));
    expect(slack.posted).toEqual([
      { channel: "C1", threadTs: "100.1", text: strings.filedReply(url, 1, false) },
    ]);
  });

  it("closes the thread: later messages get no answer, even after a restart", async () => {
    const { slack, llm, engagement } = draftedThread();
    await engagement.onCreate(click);
    const posts = slack.posted.length;

    slack.seed("C1", "100.1", { ts: "100.9", user: "U_ANA", text: "una cosa más" });
    await engagement.onMessage({
      channel: "C1",
      threadTs: "100.1",
      ts: "100.9",
      text: "una cosa más",
    });
    const restarted = setup(slack);
    slack.seed("C1", "100.1", { ts: "101.0", user: "U_ANA", text: "¿hola?" });
    await restarted.engagement.onMessage({
      channel: "C1",
      threadTs: "100.1",
      ts: "101.0",
      text: "¿hola?",
    });

    expect(slack.posted).toHaveLength(posts);
    expect(llm.requests).toHaveLength(0);
    expect(restarted.llm.requests).toHaveLength(0);
  });

  it("files once when Crear is clicked twice, and never after Cancelar", async () => {
    const twice = draftedThread();
    await Promise.all([twice.engagement.onCreate(click), twice.engagement.onCreate(click)]);
    const cancelled = draftedThread();
    await cancelled.engagement.onCancel(click);
    await cancelled.engagement.onCreate(click);

    expect(twice.github.issues).toHaveLength(1);
    expect(twice.slack.posted).toHaveLength(1);
    expect(cancelled.github.issues).toHaveLength(0);
  });

  it("does not file a draft a newer one superseded", async () => {
    const { slack, github, engagement } = draftedThread({ status: "superseded" });

    await engagement.onCreate(click);

    expect(github.issues).toHaveLength(0);
    expect(slack.updated).toHaveLength(0);
    expect(slack.posted).toHaveLength(0);
  });

  it("acts only on the newest draft, even if an older one was never marked superseded", async () => {
    const ctx = draftedThread();
    ctx.slack.seed("C1", "100.1", {
      ts: "100.7",
      botId: BOT_ID,
      text: "## Contexto / Problema\nVersión nueva.",
      metadata: {
        eventType: DRAFT_EVENT_TYPE,
        payload: {
          status: "draft",
          repo: "acme/foody",
          language: "es",
          title: "Exportar pedidos a Excel",
          version: 2,
        },
      },
    });

    await ctx.engagement.onCreate(click);
    await ctx.engagement.onRevise(click);
    await ctx.engagement.onCancel(click);

    expect(ctx.github.issues).toHaveLength(0);
    expect(ctx.slack.posted).toHaveLength(0);
    expect(ctx.slack.updated).toHaveLength(0);

    await ctx.engagement.onCreate({ ...click, messageTs: "100.7" });

    expect(ctx.github.issues.map((i) => i.title)).toEqual(["Exportar pedidos a Excel"]);
  });

  it("ignores clicks on messages that are not the bot's drafts", async () => {
    const { github, engagement } = draftedThread();

    await engagement.onCreate({ ...click, messageTs: "100.1" });
    await engagement.onCreate({ ...click, messageTs: "100.2" });
    await engagement.onCreate({ ...click, messageTs: "1.1" });

    expect(github.issues).toHaveLength(0);
  });

  it("asks for a repo and keeps the draft open when the draft has none", async () => {
    const { slack, github, engagement } = draftedThread({ repo: "" });

    await engagement.onCreate(click);

    expect(github.issues).toHaveLength(0);
    expect(github.createdLabels).toHaveLength(0);
    expect(slack.updated).toHaveLength(0);
    expect(slack.posted).toEqual([
      { channel: "C1", threadTs: "100.1", text: strings.repoMissingOnCreate },
    ]);
  });

  it("refuses a repo the GitHub App cannot access, names the available ones, and keeps the draft open", async () => {
    const { slack, github, engagement } = draftedThread({ repo: "acme/secret" });

    await engagement.onCreate(click);

    expect(github.issues).toHaveLength(0);
    expect(github.createdLabels).toHaveLength(0);
    expect(slack.updated).toHaveLength(0);
    expect(slack.posted).toEqual([
      {
        channel: "C1",
        threadTs: "100.1",
        text: strings.repoNotAllowedOnCreate("acme/secret", ["acme/docs", "acme/foody"]),
      },
    ]);
  });

  it("files in a repo the App was installed on after startup", async () => {
    const { github, engagement } = draftedThread({ repo: "acme/new" });
    github.installedRepos.push("acme/new");

    await engagement.onCreate(click);

    expect(github.issues.map((i) => i.repo)).toEqual(["acme/new"]);
  });

  it.each([
    ["Crear", "onCreate"],
    ["Revisar", "onRevise"],
    ["Cancelar", "onCancel"],
  ] as const)(
    "shows the Spanish error in the thread when %s cannot read Slack",
    async (_, handler) => {
      const { slack, github, engagement } = draftedThread();
      slack.failNextRead = new Error("slack_webapi_platform_error: ratelimited");

      await engagement[handler](click);

      expect(github.issues).toHaveLength(0);
      expect(slack.posted).toEqual([
        { channel: "C1", threadTs: "100.1", text: strings.genericError },
      ]);
    },
  );

  it("apologises and keeps the draft open when GitHub fails, so Crear can be retried", async () => {
    const { slack, github, engagement } = draftedThread();
    github.failNextCreate = new Error("HttpError: Bad credentials");

    await engagement.onCreate(click);

    const statuses = slack.updated.map((u) => u.metadata?.event_payload.status);
    expect(statuses).toEqual(["filing", "draft"]);
    expect(slack.updated.at(-1)?.blocks.some((b) => b.type === "actions")).toBe(true);
    expect(slack.posted).toEqual([
      { channel: "C1", threadTs: "100.1", text: strings.genericError },
    ]);

    await engagement.onCreate(click);

    expect(github.issues).toHaveLength(1);
    expect(slack.updated.at(-1)?.metadata?.event_payload.status).toBe("filed");
  });

  it("marks the draft filing, without buttons, before it creates the issue", async () => {
    const { slack, github, engagement } = draftedThread();
    let statusWhileFiling: unknown;
    let buttonsWhileFiling: boolean | undefined;
    github.beforeCreate = () => {
      statusWhileFiling = slack.updated.at(-1)?.metadata?.event_payload.status;
      buttonsWhileFiling = slack.blocksOf(DRAFT_TS)?.some((b) => b.type === "actions");
    };

    await engagement.onCreate(click);

    expect(statusWhileFiling).toBe("filing");
    expect(buttonsWhileFiling).toBe(false);
    expect(slack.updated.map((u) => u.metadata?.event_payload.status)).toEqual(["filing", "filed"]);
  });

  it("still replies with the link when marking the draft filed fails, and never files it twice", async () => {
    const { slack, github, engagement } = draftedThread();
    slack.failUpdate = (msg) => msg.metadata?.event_payload.status === "filed";

    await engagement.onCreate(click);
    await engagement.onCreate(click);

    const url = "https://github.com/acme/foody/issues/1";
    expect(github.issues).toHaveLength(1);
    expect(slack.posted).toEqual([
      { channel: "C1", threadTs: "100.1", text: strings.filedReply(url, 1, false) },
    ]);
  });

  it("treats a draft stuck in filing as closing the thread, so no new draft can be filed there", async () => {
    const { slack, llm, engagement } = draftedThread();
    slack.failUpdate = (msg) => msg.metadata?.event_payload.status === "filed";
    await engagement.onCreate(click);
    const posts = slack.posted.length;

    slack.seed("C1", "100.1", { ts: "100.9", user: "U_ANA", text: "gracias" });
    await engagement.onMessage({ channel: "C1", threadTs: "100.1", ts: "100.9", text: "gracias" });
    expect(slack.posted).toHaveLength(posts);

    const mention = `<@${BOT_USER_ID}> otra cosa`;
    slack.seed("C1", "100.1", { ts: "101.0", user: "U_ANA", text: mention });
    await engagement.onMention({ channel: "C1", threadTs: "100.1", ts: "101.0", text: mention });

    expect(llm.requests).toHaveLength(0);
    expect(slack.posted.slice(posts).map((p) => p.text)).toEqual([strings.threadClosed(false)]);
  });
});
