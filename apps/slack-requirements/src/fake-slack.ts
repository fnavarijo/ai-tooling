import type { types } from "@slack/bolt";
import type { OutgoingMessage, SlackPort, ThreadMessage } from "./slack-port.js";

export interface PostedMessage {
  channel: string;
  threadTs: string;
  text: string;
  blocks?: types.KnownBlock[];
  metadata?: OutgoingMessage["metadata"];
}

export interface UpdatedMessage extends OutgoingMessage {
  ts: string;
  blocks: types.KnownBlock[];
}

/**
 * In-memory SlackPort for tests. Threads are keyed by `channel:threadTs`. Posted messages keep
 * their metadata and read back the way Slack returns them with `include_all_metadata`.
 */
export class FakeSlack implements SlackPort {
  readonly posted: PostedMessage[] = [];
  readonly updated: UpdatedMessage[] = [];
  readonly threadReads: string[] = [];
  private readonly threads = new Map<string, ThreadMessage[]>();
  private readonly blocksByTs = new Map<string, types.KnownBlock[]>();
  private nextTs = 1;

  constructor(private readonly botId: string) {}

  /** Seeds a message into a thread, as if it already existed in Slack. */
  seed(channel: string, threadTs: string, message: ThreadMessage): void {
    this.thread(channel, threadTs).push({ ...message, threadTs });
  }

  /** When set, the next read throws this error instead of reading. */
  failNextRead: Error | undefined;

  async readThread(channel: string, threadTs: string): Promise<ThreadMessage[]> {
    this.threadReads.push(`${channel}:${threadTs}`);
    if (this.failNextRead) {
      const error = this.failNextRead;
      this.failNextRead = undefined;
      throw error;
    }
    return structuredClone(this.thread(channel, threadTs));
  }

  /** The blocks a message currently shows. */
  blocksOf(ts: string): types.KnownBlock[] | undefined {
    return this.blocksByTs.get(ts);
  }

  private readonly gates: Promise<void>[] = [];
  /** Posts started from now on wait (one gate per post, in order) until the returned function is called. */
  holdNextPost(): () => void {
    let release!: () => void;
    this.gates.push(new Promise((resolve) => (release = resolve)));
    return release;
  }

  /** When set, the next post throws this error instead of posting. */
  failNextPost: Error | undefined;

  /** Top-level messages the bot posted, with the ts they got. */
  readonly topLevel: Array<OutgoingMessage & { ts: string }> = [];

  async postMessage(msg: OutgoingMessage): Promise<{ ts: string }> {
    if (this.failNextPost) {
      const error = this.failNextPost;
      this.failNextPost = undefined;
      throw error;
    }
    const ts = `9000.${String(this.nextTs++).padStart(6, "0")}`;
    this.topLevel.push({ ...msg, ts });
    this.thread(msg.channel, ts).push({
      ts,
      botId: this.botId,
      text: asStored(msg.text),
      ...(msg.metadata ? { metadata: readBack(msg.metadata) } : {}),
    });
    return { ts };
  }

  async postInThread(msg: PostedMessage): Promise<{ ts: string }> {
    const gate = this.gates.shift();
    if (gate) await gate;
    if (this.failNextPost) {
      const error = this.failNextPost;
      this.failNextPost = undefined;
      throw error;
    }
    const ts = `9000.${String(this.nextTs++).padStart(6, "0")}`;
    this.posted.push(msg);
    this.thread(msg.channel, msg.threadTs).push({
      ts,
      threadTs: msg.threadTs,
      botId: this.botId,
      text: asStored(msg.text),
      ...(msg.metadata ? { metadata: readBack(msg.metadata) } : {}),
    });
    if (msg.blocks) this.blocksByTs.set(ts, msg.blocks);
    return { ts };
  }

  /** When set, updates it returns true for throw instead of updating. */
  failUpdate: ((msg: UpdatedMessage) => boolean) | undefined;

  async updateMessage(msg: UpdatedMessage): Promise<void> {
    if (this.failUpdate?.(msg)) throw new Error(`slack_webapi_platform_error: ${msg.ts}`);
    this.updated.push(msg);
    for (const [key, messages] of this.threads) {
      if (!key.startsWith(`${msg.channel}:`)) continue;
      const found = messages.find((m) => m.ts === msg.ts);
      if (!found) continue;
      found.text = asStored(msg.text);
      if (msg.metadata) found.metadata = readBack(msg.metadata);
      this.blocksByTs.set(msg.ts, msg.blocks);
      return;
    }
    throw new Error(`message_not_found: ${msg.ts}`);
  }

  async permalink(channel: string, ts: string): Promise<string> {
    return `https://example.slack.com/archives/${channel}/p${ts.replace(".", "")}`;
  }

  private thread(channel: string, threadTs: string): ThreadMessage[] {
    const key = `${channel}:${threadTs}`;
    let messages = this.threads.get(key);
    if (!messages) {
      messages = [];
      this.threads.set(key, messages);
    }
    return messages;
  }
}

/** Text as Slack stores it: a bare URL becomes `<url>`; links already in `<…>` stay as they are. */
function asStored(text: string): string {
  return text.replace(/(^|[^<|])(https?:\/\/[^\s<>|]+)/g, "$1<$2>");
}

function readBack(metadata: NonNullable<OutgoingMessage["metadata"]>) {
  return { eventType: metadata.event_type, payload: { ...metadata.event_payload } };
}
