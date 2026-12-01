import {
  type Effort,
  type LlmClient,
  runToolLoop,
  type ToolLoopResult,
  type Usage,
} from "@ai-tooling/llm";
import { toConversation } from "./conversation.js";
import { createKeyedQueue } from "./keyed-queue.js";
import type { SlackPort, ThreadMessage } from "./slack-port.js";
import { strings } from "./strings.js";

/** The subset of pino the engagement logic uses. */
export interface Logger {
  info(details: Record<string, unknown>, message: string): void;
  error(details: Record<string, unknown>, message: string): void;
}

/** A skill ready to run: its Slack-adapted system prompt and the model settings for it. */
export interface RunnableSkill {
  name: string;
  systemPrompt: string;
  model: string;
  effort: Effort;
}

export interface EngagementDeps {
  slack: SlackPort;
  llm: LlmClient;
  skill: RunnableSkill;
  log: Logger;
  /** Our bot's `bot_id` (from `auth.test`), used to recognise our own posts in a thread. */
  botId: string;
  /** Our bot's user ID (from `auth.test`), used to recognise mentions. */
  botUserId: string;
}

export interface MentionEvent {
  channel: string;
  ts: string;
  threadTs?: string;
  user?: string;
  text: string;
}

export interface MessageEvent {
  channel: string;
  ts: string;
  threadTs?: string;
  user?: string;
  text: string;
  subtype?: string;
  botId?: string;
}

/**
 * Decides which Slack events the bot answers, and answers them by running the skill over the
 * whole thread. Stateless apart from caches: every turn rebuilds the conversation from Slack.
 *
 * A thread is engaged once the bot has posted in it. Engaged threads are cached in memory;
 * on a miss (e.g. after a restart) the turn's own read of the thread decides.
 */
export function createEngagement(deps: EngagementDeps) {
  const { slack, llm, skill, log, botId, botUserId } = deps;
  const engaged = new Set<string>();
  const enqueue = createKeyedQueue();
  const key = (channel: string, threadTs: string) => `${channel}:${threadTs}`;

  /** Reads the thread, asks Claude for the next reply, and posts it. */
  async function takeTurn(
    channel: string,
    threadTs: string,
    trigger: MentionEvent | MessageEvent,
    thread: ThreadMessage[],
  ): Promise<void> {
    const threadId = key(channel, threadTs);
    const messages = toConversation(withTrigger(thread, trigger), {
      botId,
      botUserId,
      skipBotTexts: [strings.genericError],
    });
    // An earlier turn already answered everything (e.g. two quick messages, one reply).
    // Sending a conversation that ends with the assistant would also be a prefill, which the model rejects.
    if (messages.at(-1)?.role !== "user") return;

    const started = performance.now();
    const logTurn = (outcome: string, usage: Usage, toolCalls: string[]) =>
      log.info(
        {
          threadId,
          skill: skill.name,
          model: skill.model,
          outcome,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          latencyMs: Math.round(performance.now() - started),
          toolCalls,
        },
        "turn",
      );

    let result: ToolLoopResult;
    try {
      result = await runToolLoop({
        client: llm,
        model: skill.model,
        effort: skill.effort,
        system: skill.systemPrompt,
        messages,
      });
    } catch (error) {
      // Usage of a failed loop is unknown here; the error itself is logged by inThread.
      logTurn("error", { inputTokens: 0, outputTokens: 0 }, []);
      throw error;
    }
    logTurn(result.outcome, result.usage, result.toolCalls);

    if (result.outcome !== "reply") throw new Error(`model turn ended with ${result.outcome}`);
    if (result.text === "") throw new Error("model returned an empty reply");
    await slack.postInThread({ channel, threadTs, text: result.text });
    engaged.add(threadId);
  }

  /** Runs `task` after earlier work in the same thread; on failure, logs and apologises in the thread. */
  function inThread(channel: string, threadTs: string, task: () => Promise<void>): Promise<void> {
    const threadId = key(channel, threadTs);
    return enqueue(threadId, async () => {
      try {
        await task();
      } catch (error) {
        log.error({ err: error, threadId, skill: skill.name }, "failed to handle Slack event");
        try {
          await slack.postInThread({ channel, threadTs, text: strings.genericError });
        } catch (postError) {
          log.error({ err: postError, threadId }, "failed to post error message");
        }
      }
    });
  }

  return {
    onMention(event: MentionEvent): Promise<void> {
      const threadTs = event.threadTs ?? event.ts;
      return inThread(event.channel, threadTs, async () => {
        const thread = await slack.readThread(event.channel, threadTs);
        await takeTurn(event.channel, threadTs, event, thread);
      });
    },

    onMessage(event: MessageEvent): Promise<void> {
      const { channel, threadTs } = event;
      if (event.subtype !== undefined || event.botId !== undefined) return Promise.resolve();
      if (threadTs === undefined) return Promise.resolve();
      // app_mention fires for these too; let onMention answer them exactly once.
      if (event.text.includes(`<@${botUserId}>`)) return Promise.resolve();
      return inThread(channel, threadTs, async () => {
        const thread = await slack.readThread(channel, threadTs);
        const isEngaged =
          engaged.has(key(channel, threadTs)) || thread.some((m) => m.botId === botId);
        if (!isEngaged) return;
        await takeTurn(channel, threadTs, event, thread);
      });
    },
  };
}

/** Slack may not return a just-posted message yet; make sure the one we are answering is there. */
function withTrigger(
  thread: ThreadMessage[],
  trigger: MentionEvent | MessageEvent,
): ThreadMessage[] {
  if (thread.some((m) => m.ts === trigger.ts)) return thread;
  const message: ThreadMessage = {
    ts: trigger.ts,
    text: trigger.text,
    ...(trigger.user ? { user: trigger.user } : {}),
  };
  // Slack ts strings compare correctly digit-run by digit-run; never parse them as floats.
  return [...thread, message].sort((a, b) => a.ts.localeCompare(b.ts, "en", { numeric: true }));
}
