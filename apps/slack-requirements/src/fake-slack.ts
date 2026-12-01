import type { SlackPort, ThreadMessage } from "./slack-port.js";

export interface PostedMessage {
  channel: string;
  threadTs: string;
  text: string;
}

/** In-memory SlackPort for tests. Threads are keyed by `channel:threadTs`. */
export class FakeSlack implements SlackPort {
  readonly posted: PostedMessage[] = [];
  readonly threadReads: string[] = [];
  private readonly threads = new Map<string, ThreadMessage[]>();
  private nextTs = 1;

  constructor(private readonly botId: string) {}

  /** Seeds a message into a thread, as if it already existed in Slack. */
  seed(channel: string, threadTs: string, message: ThreadMessage): void {
    this.thread(channel, threadTs).push(message);
  }

  async readThread(channel: string, threadTs: string): Promise<ThreadMessage[]> {
    this.threadReads.push(`${channel}:${threadTs}`);
    return [...this.thread(channel, threadTs)];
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
    this.thread(msg.channel, msg.threadTs).push({ ts, botId: this.botId, text: msg.text });
    return { ts };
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
