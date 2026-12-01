import type { LlmMessage } from "@ai-tooling/llm";
import type { ThreadMessage } from "./slack-port.js";

export interface ConversationOptions {
  /** Our bot's `bot_id`: its posts become assistant turns. */
  botId: string;
  /** Our bot's user ID: mentions of it are stripped from user text. */
  botUserId: string;
  /** Bot posts that are not part of the conversation, such as error notices. */
  skipBotTexts?: string[];
}

/**
 * Turns a Slack thread into Messages API turns. Our posts are the assistant; everyone else is
 * the user, prefixed with their mention so the model can tell people apart. Consecutive
 * messages from the same side are merged, since the API expects alternating roles. The result
 * starts with a user turn; it ends with an assistant turn when the bot already has the last word.
 */
export function toConversation(
  thread: ThreadMessage[],
  options: ConversationOptions,
): LlmMessage[] {
  const { botId, botUserId, skipBotTexts = [] } = options;
  const mention = `<@${botUserId}>`;
  const turns: Array<{ role: "user" | "assistant"; content: string }> = [];

  for (const message of thread) {
    const ours = message.botId === botId;
    if (ours && skipBotTexts.includes(message.text)) continue;
    const text = ours ? message.text.trim() : message.text.replaceAll(mention, "").trim();
    if (text === "") continue;
    const role = ours ? "assistant" : "user";
    const content = !ours && message.user ? `<@${message.user}>: ${text}` : text;

    const last = turns.at(-1);
    if (last?.role === role) last.content += `\n\n${content}`;
    else if (role === "user" || turns.length > 0) turns.push({ role, content });
  }

  return turns;
}
