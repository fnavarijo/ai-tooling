import type { LlmMessage } from "@ai-tooling/llm";
import { readDraftState } from "./draft.js";
import type { ThreadMessage } from "./slack-port.js";

export interface ConversationOptions {
  /** Our bot's `bot_id`: its posts become assistant turns. */
  botId: string;
  /** Our bot's user ID: mentions of it are stripped from user text. */
  botUserId: string;
  /** Bot posts that are not part of the conversation, such as error notices. */
  skipBotTexts?: string[];
  /**
   * Context budget, in characters of turn content. Over it, the oldest messages are dropped
   * first; the opening message, the latest non-superseded draft and the newest message are always kept, even
   * if they alone exceed it.
   */
  budgetChars?: number;
}

type Role = "user" | "assistant";
interface Entry {
  role: Role;
  content: string;
  pinned: boolean;
}

/** Joins merged messages; counted against the budget too. */
const SEPARATOR = "\n\n";

/**
 * Turns a Slack thread into Messages API turns. Our posts are the assistant; everyone else is
 * the user, prefixed with their mention so the model can tell people apart. Consecutive
 * messages from the same side are merged, since the API expects alternating roles. The result
 * starts with a user turn; it ends with an assistant turn when the bot already has the last word.
 * With a budget, long threads are trimmed first (see `budgetChars`).
 */
export function toConversation(
  thread: ThreadMessage[],
  options: ConversationOptions,
): LlmMessage[] {
  const entries = toEntries(thread, options);
  const kept = options.budgetChars === undefined ? entries : trim(entries, options.budgetChars);

  const turns: Array<{ role: Role; content: string }> = [];
  for (const { role, content } of kept) {
    const last = turns.at(-1);
    if (last?.role === role) last.content += `${SEPARATOR}${content}`;
    else turns.push({ role, content });
  }
  return turns;
}

/** One entry per message in the conversation, starting at the first user message (the opening). */
function toEntries(thread: ThreadMessage[], options: ConversationOptions): Entry[] {
  const { botId, botUserId, skipBotTexts = [] } = options;
  const mention = `<@${botUserId}>`;
  const entries: Entry[] = [];
  let latestDraft: Entry | undefined;

  for (const message of thread) {
    const ours = message.botId === botId;
    if (ours && skipBotTexts.includes(message.text)) continue;
    const text = ours ? message.text.trim() : message.text.replaceAll(mention, "").trim();
    if (text === "") continue;
    if (ours && entries.length === 0) continue;
    const content = !ours && message.user ? `<@${message.user}>: ${text}` : text;

    const entry: Entry = {
      role: ours ? "assistant" : "user",
      content,
      pinned: entries.length === 0,
    };
    entries.push(entry);
    // A superseded draft was replaced by a newer one; the current draft is the one to keep.
    const draft = ours ? readDraftState(message.metadata) : undefined;
    if (draft && draft.status !== "superseded") latestDraft = entry;
  }

  if (latestDraft) latestDraft.pinned = true;
  // The newest message is what this turn answers.
  const newest = entries.at(-1);
  if (newest) newest.pinned = true;
  return entries;
}

/** Drops the oldest unpinned entries until the conversation fits the budget. */
function trim(entries: Entry[], budgetChars: number): Entry[] {
  const size = (e: Entry) => e.content.length + SEPARATOR.length;
  // Every entry but the last is followed by a separator.
  let total = entries.reduce((sum, e) => sum + size(e), 0) - SEPARATOR.length;
  const dropped = new Set<Entry>();
  for (const entry of entries) {
    if (total <= budgetChars) break;
    if (entry.pinned) continue;
    dropped.add(entry);
    total -= size(entry);
  }
  return entries.filter((e) => !dropped.has(e));
}
