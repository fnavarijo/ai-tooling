import type { webApi } from "@slack/bolt";
import type { SlackPort, ThreadMessage } from "./slack-port.js";

type SlackMessage = NonNullable<webApi.ConversationsRepliesResponse["messages"]>[number];

/** SlackPort over Slack's Web API. Thin on purpose: logic lives behind the port. */
export function createSlackWebAdapter(client: webApi.WebClient): SlackPort {
  return {
    async readThread(channel, threadTs) {
      const messages: ThreadMessage[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.conversations.replies({
          channel,
          ts: threadTs,
          limit: 200,
          include_all_metadata: true,
          ...(cursor ? { cursor } : {}),
        });
        for (const m of page.messages ?? []) {
          const message = toThreadMessage(m);
          if (message) messages.push(message);
        }
        cursor = page.response_metadata?.next_cursor || undefined;
      } while (cursor);
      return messages;
    },

    async readMessage(channel, ts) {
      // With a reply's ts Slack returns its thread from the parent; the window narrows it.
      // No limit: the parent may still come first, so pick the message by ts.
      const page = await client.conversations.replies({
        channel,
        ts,
        oldest: ts,
        latest: ts,
        inclusive: true,
        include_all_metadata: true,
      });
      const found = page.messages?.find((m) => m.ts === ts);
      return found ? toThreadMessage(found) : undefined;
    },

    async postMessage({ channel, text, blocks, metadata }) {
      const result = await client.chat.postMessage({
        channel,
        text,
        ...(blocks ? { blocks } : {}),
        ...(metadata ? { metadata } : {}),
      });
      if (!result.ts) throw new Error("chat.postMessage returned no ts");
      return { ts: result.ts };
    },

    async postInThread({ channel, threadTs, text, blocks, metadata }) {
      const result = await client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text,
        ...(blocks ? { blocks } : {}),
        ...(metadata ? { metadata } : {}),
      });
      if (!result.ts) throw new Error("chat.postMessage returned no ts");
      return { ts: result.ts };
    },

    async updateMessage({ channel, ts, text, blocks, metadata }) {
      await client.chat.update({ channel, ts, text, blocks, ...(metadata ? { metadata } : {}) });
    },

    async permalink(channel, ts) {
      const result = await client.chat.getPermalink({ channel, message_ts: ts });
      if (!result.permalink) throw new Error("chat.getPermalink returned no permalink");
      return result.permalink;
    },
  };
}

function toThreadMessage(m: SlackMessage): ThreadMessage | undefined {
  if (!m.ts) return undefined;
  const metadata = m.metadata as
    | { event_type?: string; event_payload?: Record<string, unknown> }
    | undefined;
  return {
    ts: m.ts,
    text: m.text ?? "",
    ...(m.thread_ts ? { threadTs: m.thread_ts } : {}),
    ...(m.user ? { user: m.user } : {}),
    ...(m.bot_id ? { botId: m.bot_id } : {}),
    ...(metadata?.event_type
      ? { metadata: { eventType: metadata.event_type, payload: metadata.event_payload ?? {} } }
      : {}),
  };
}
