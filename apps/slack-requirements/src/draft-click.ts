import type { BlockAction } from "@slack/bolt";
import type { DraftClick } from "./engagement.js";

/** A button click as the engagement logic sees it. Our drafts always sit in a thread. */
export function toDraftClick(click: BlockAction): DraftClick {
  const messageTs: string = click.container.message_ts;
  const threadTs: unknown = click.message?.thread_ts ?? click.container.thread_ts;
  return {
    channel: click.container.channel_id,
    messageTs,
    // A top-level message is its own thread: reading it finds no draft, so the click is ignored.
    threadTs: typeof threadTs === "string" ? threadTs : messageTs,
    user: click.user.id,
  };
}
