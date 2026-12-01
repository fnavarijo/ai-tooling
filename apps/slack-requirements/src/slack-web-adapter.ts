import type { webApi } from "@slack/bolt";
import type { SlackPort, ThreadMessage } from "./slack-port.js";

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
          if (!m.ts) continue;
          messages.push({
            ts: m.ts,
            text: m.text ?? "",
            ...(m.user ? { user: m.user } : {}),
            ...(m.bot_id ? { botId: m.bot_id } : {}),
          });
        }
        cursor = page.response_metadata?.next_cursor || undefined;
      } while (cursor);
      return messages;
    },

    async postInThread({ channel, threadTs, text }) {
      const result = await client.chat.postMessage({ channel, thread_ts: threadTs, text });
      if (!result.ts) throw new Error("chat.postMessage returned no ts");
      return { ts: result.ts };
    },
  };
}
