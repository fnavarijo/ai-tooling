import type { BlockAction } from "@slack/bolt";
import { describe, expect, it } from "vitest";
import { toDraftClick } from "./draft-click.js";

/** The parts of a `block_actions` payload for a button on a message that the bot reads. */
function payload(message: Record<string, unknown>): BlockAction {
  return {
    type: "block_actions",
    user: { id: "U_LUIS", name: "luis" },
    container: {
      type: "message",
      channel_id: "C1",
      message_ts: "100.5",
      is_ephemeral: false,
    },
    message: { type: "message", ts: "100.5", ...message },
  } as unknown as BlockAction;
}

describe("toDraftClick", () => {
  it("takes the channel, message, thread and clicker from a click on a thread reply", () => {
    expect(toDraftClick(payload({ thread_ts: "100.1" }))).toEqual({
      channel: "C1",
      messageTs: "100.5",
      threadTs: "100.1",
      user: "U_LUIS",
    });
  });

  it("uses the message as its own thread when the payload names none", () => {
    expect(toDraftClick(payload({})).threadTs).toBe("100.5");
  });
});
