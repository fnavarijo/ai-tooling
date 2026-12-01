/** A message as read back from a Slack thread. `ts` values are strings; never convert them to numbers. */
export interface ThreadMessage {
  ts: string;
  user?: string;
  botId?: string;
  text: string;
}

/** The only Slack operations the app logic depends on. */
export interface SlackPort {
  readThread(channel: string, threadTs: string): Promise<ThreadMessage[]>;
  postInThread(msg: { channel: string; threadTs: string; text: string }): Promise<{ ts: string }>;
}
