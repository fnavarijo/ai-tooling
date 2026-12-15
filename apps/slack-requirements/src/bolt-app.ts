import {
  createGithubAppClient,
  createGithubAppReader,
  RESEARCH_TOOL_NAMES,
} from "@ai-tooling/github";
import { createAnthropicClient } from "@ai-tooling/llm";
import { loadSkill, wrapForSlack } from "@ai-tooling/skills";
import { App, type BlockAction, LogLevel } from "@slack/bolt";
import type { Logger } from "pino";
import { config } from "./config.js";
import { DRAFT_ACTIONS, proposeDraftTool } from "./draft.js";
import { createEngagement, type DraftClick } from "./engagement.js";
import type { Env } from "./env.js";
import { createSlackWebAdapter } from "./slack-web-adapter.js";
import { strings } from "./strings.js";

/** Builds the Bolt app in Socket Mode and wires Slack events to the engagement logic. */
export async function createBoltApp(env: Env, logger: Logger): Promise<App> {
  const app = new App({
    token: env.SLACK_BOT_TOKEN,
    appToken: env.SLACK_APP_TOKEN,
    socketMode: true,
    logLevel: LogLevel.INFO,
  });

  const auth = await app.client.auth.test();
  if (!auth.bot_id || !auth.user_id) throw new Error("auth.test did not return bot_id and user_id");

  const skillName = config.activeSkill;
  const skill = await loadSkill(skillName);
  const githubCredentials = { appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY };
  const engagement = createEngagement({
    slack: createSlackWebAdapter(app.client),
    llm: createAnthropicClient(env.ANTHROPIC_API_KEY),
    github: createGithubAppClient(githubCredentials),
    reader: createGithubAppReader(githubCredentials),
    skill: {
      name: skillName,
      systemPrompt: wrapForSlack(skill, {
        tools: [...RESEARCH_TOOL_NAMES],
        draftTool: proposeDraftTool.name,
      }),
      ...config.skills[skillName],
    },
    log: logger,
    botId: auth.bot_id,
    botUserId: auth.user_id,
    repos: { channelDefaults: config.channelRepos, languages: config.repoLanguages },
  });

  // Buttons must be acked within 3 seconds even in Socket Mode; the slow work comes after.
  const buttons = [
    [DRAFT_ACTIONS.create, engagement.onCreate],
    [DRAFT_ACTIONS.revise, engagement.onRevise],
    [DRAFT_ACTIONS.cancel, engagement.onCancel],
  ] as const;
  for (const [actionId, handle] of buttons) {
    app.action(actionId, async ({ ack, body }) => {
      await ack();
      await handle(toDraftClick(body as BlockAction));
    });
  }

  // Commands must be acked within 3 seconds too; an empty request just gets the usage, privately.
  app.command("/requirements", async ({ ack, command, respond }) => {
    const text = command.text.trim();
    if (text === "") {
      await ack(strings.commandUsage);
      return;
    }
    await ack();
    await engagement.onCommand(
      { channel: command.channel_id, user: command.user_id, text },
      async (reply) => {
        await respond({ response_type: "ephemeral", text: reply });
      },
    );
  });

  // Events are acked by Bolt before listeners run, so slow work here is fine.
  app.event("app_mention", async ({ event }) => {
    await engagement.onMention({
      channel: event.channel,
      ts: event.ts,
      text: event.text,
      ...(event.thread_ts ? { threadTs: event.thread_ts } : {}),
      ...(event.user ? { user: event.user } : {}),
    });
  });

  app.event("message", async ({ event }) => {
    // The message event is a wide union; read the fields defensively.
    const m = event as {
      channel: string;
      ts: string;
      thread_ts?: string;
      user?: string;
      text?: string;
      subtype?: string;
      bot_id?: string;
      channel_type?: string;
    };
    await engagement.onMessage({
      channel: m.channel,
      ts: m.ts,
      text: m.text ?? "",
      ...(m.thread_ts ? { threadTs: m.thread_ts } : {}),
      ...(m.user ? { user: m.user } : {}),
      ...(m.subtype ? { subtype: m.subtype } : {}),
      ...(m.bot_id ? { botId: m.bot_id } : {}),
      ...(m.channel_type ? { channelType: m.channel_type } : {}),
    });
  });

  app.error(async (error) => {
    logger.error({ err: error }, "unhandled Bolt error");
  });

  return app;
}

/** A button click as the engagement logic sees it. Our drafts always sit in a thread. */
function toDraftClick(click: BlockAction): DraftClick {
  const messageTs: string = click.container.message_ts;
  const threadTs: unknown = click.message?.thread_ts ?? click.container.thread_ts;
  return {
    channel: click.container.channel_id,
    messageTs,
    // A top-level message is its own thread: reading it finds no draft, so the click is ignored.
    threadTs: typeof threadTs === "string" ? threadTs : messageTs,
    user: click.user.id,
  };
}
