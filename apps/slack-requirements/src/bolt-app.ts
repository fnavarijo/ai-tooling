import { App, LogLevel } from "@slack/bolt";
import { createEngagement } from "./engagement.js";
import type { Env } from "./env.js";
import { createSlackWebAdapter } from "./slack-web-adapter.js";

/** Builds the Bolt app in Socket Mode and wires Slack events to the engagement logic. */
export async function createBoltApp(env: Env): Promise<App> {
  const app = new App({
    token: env.SLACK_BOT_TOKEN,
    appToken: env.SLACK_APP_TOKEN,
    socketMode: true,
    logLevel: LogLevel.INFO,
  });

  const auth = await app.client.auth.test();
  if (!auth.bot_id || !auth.user_id) throw new Error("auth.test did not return bot_id and user_id");

  const engagement = createEngagement({
    slack: createSlackWebAdapter(app.client),
    botId: auth.bot_id,
    botUserId: auth.user_id,
    log: { error: (details, message) => app.logger.error(message, details) },
  });

  // Events are acked by Bolt before listeners run, so slow work here is fine.
  app.event("app_mention", async ({ event }) => {
    await engagement.onMention({
      channel: event.channel,
      ts: event.ts,
      text: event.text,
      ...(event.thread_ts ? { threadTs: event.thread_ts } : {}),
    });
  });

  app.event("message", async ({ event }) => {
    // The message event is a wide union; read the fields defensively.
    const m = event as {
      channel: string;
      ts: string;
      thread_ts?: string;
      text?: string;
      subtype?: string;
      bot_id?: string;
    };
    await engagement.onMessage({
      channel: m.channel,
      ts: m.ts,
      text: m.text ?? "",
      ...(m.thread_ts ? { threadTs: m.thread_ts } : {}),
      ...(m.subtype ? { subtype: m.subtype } : {}),
      ...(m.bot_id ? { botId: m.bot_id } : {}),
    });
  });

  app.error(async (error) => {
    app.logger.error("Unhandled Bolt error", error);
  });

  return app;
}
