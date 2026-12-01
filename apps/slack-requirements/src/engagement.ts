import { createKeyedQueue } from "./keyed-queue.js";
import type { SlackPort } from "./slack-port.js";
import { strings } from "./strings.js";

export interface Logger {
  error(details: Record<string, unknown>, message: string): void;
}

const silentLogger: Logger = { error: () => {} };

export interface EngagementDeps {
  slack: SlackPort;
  /** Our bot's `bot_id` (from `auth.test`), used to recognise our own posts in a thread. */
  botId: string;
  /** Our bot's user ID (from `auth.test`), used to recognise mentions. */
  botUserId: string;
  log?: Logger;
}

export interface MentionEvent {
  channel: string;
  ts: string;
  threadTs?: string;
  text: string;
}

export interface MessageEvent {
  channel: string;
  ts: string;
  threadTs?: string;
  text: string;
  subtype?: string;
  botId?: string;
}

/**
 * Decides which Slack events the bot answers, and answers them in the right thread.
 *
 * A thread is engaged once the bot has posted in it. Engaged threads are cached in memory;
 * on a miss (e.g. after a restart) the thread is read back from Slack.
 */
export function createEngagement(deps: EngagementDeps) {
  const { slack, botId, botUserId, log = silentLogger } = deps;
  const engaged = new Set<string>();
  const enqueue = createKeyedQueue();
  const key = (channel: string, threadTs: string) => `${channel}:${threadTs}`;

  async function isEngaged(channel: string, threadTs: string): Promise<boolean> {
    if (engaged.has(key(channel, threadTs))) return true;
    const messages = await slack.readThread(channel, threadTs);
    const found = messages.some((m) => m.botId === botId);
    if (found) engaged.add(key(channel, threadTs));
    return found;
  }

  async function reply(channel: string, threadTs: string, text: string): Promise<void> {
    await slack.postInThread({ channel, threadTs, text });
    engaged.add(key(channel, threadTs));
  }

  /** Runs `task` after earlier work in the same thread; on failure, logs and apologises in the thread. */
  function inThread(channel: string, threadTs: string, task: () => Promise<void>): Promise<void> {
    return enqueue(key(channel, threadTs), async () => {
      try {
        await task();
      } catch (error) {
        log.error({ err: error, channel, threadTs }, "failed to handle Slack event");
        try {
          await slack.postInThread({ channel, threadTs, text: strings.genericError });
        } catch (postError) {
          log.error({ err: postError, channel, threadTs }, "failed to post error message");
        }
      }
    });
  }

  return {
    onMention(event: MentionEvent): Promise<void> {
      const threadTs = event.threadTs ?? event.ts;
      return inThread(event.channel, threadTs, () =>
        reply(event.channel, threadTs, strings.greeting),
      );
    },

    onMessage(event: MessageEvent): Promise<void> {
      const { channel, threadTs } = event;
      if (event.subtype !== undefined || event.botId !== undefined) return Promise.resolve();
      if (threadTs === undefined) return Promise.resolve();
      // app_mention fires for these too; let onMention answer them exactly once.
      if (event.text.includes(`<@${botUserId}>`)) return Promise.resolve();
      return inThread(channel, threadTs, async () => {
        if (!(await isEngaged(channel, threadTs))) return;
        await reply(channel, threadTs, strings.followUp);
      });
    },
  };
}
