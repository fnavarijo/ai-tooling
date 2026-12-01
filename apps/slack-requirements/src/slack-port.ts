import type { types } from "@slack/bolt";

/** Slack message metadata as read back. */
export interface MessageMetadata {
  eventType: string;
  payload: Record<string, unknown>;
}

/** Slack message metadata as written. Keep the payload flat: Slack rejects nested objects. */
export interface OutgoingMetadata {
  event_type: string;
  event_payload: Record<string, string | number | boolean>;
}

/** A message as read back from a Slack thread. `ts` values are strings; never convert them to numbers. */
export interface ThreadMessage {
  ts: string;
  /** The parent's ts, for messages that are in a thread. */
  threadTs?: string;
  user?: string;
  botId?: string;
  /** As Slack returns it: `&`, `<` and `>` are HTML-escaped. */
  text: string;
  metadata?: MessageMetadata;
}

export interface OutgoingMessage {
  channel: string;
  text: string;
  blocks?: types.KnownBlock[];
  metadata?: OutgoingMetadata;
}

/** The only Slack operations the app logic depends on. */
export interface SlackPort {
  readThread(channel: string, threadTs: string): Promise<ThreadMessage[]>;
  /** One message by ts, including thread replies; undefined if it is gone. */
  readMessage(channel: string, ts: string): Promise<ThreadMessage | undefined>;
  /** Posts a new top-level message, e.g. the parent of a thread the bot starts itself. */
  postMessage(msg: OutgoingMessage): Promise<{ ts: string }>;
  postInThread(msg: OutgoingMessage & { threadTs: string }): Promise<{ ts: string }>;
  /** Replaces a message's text and blocks; metadata is replaced when given and kept otherwise. */
  updateMessage(msg: OutgoingMessage & { ts: string; blocks: types.KnownBlock[] }): Promise<void>;
  /** A link to a message, for the issue's origin line. */
  permalink(channel: string, ts: string): Promise<string>;
}
