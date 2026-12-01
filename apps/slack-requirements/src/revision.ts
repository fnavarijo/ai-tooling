import { readDraftState } from "./draft.js";
import type { OutgoingMetadata, ThreadMessage } from "./slack-port.js";
import { strings } from "./strings.js";

/** Slack `event_type` of the bot's "what should change?" prompt after a Revisar click. */
export const REVISION_EVENT_TYPE = "requirements_revision";

/** The prompt posted on Revisar. Its metadata marks the thread as waiting for the change. */
export function revisionPrompt(
  user: string,
  draftVersion: number,
): { text: string; metadata: OutgoingMetadata } {
  return {
    text: strings.revisePrompt(user),
    metadata: { event_type: REVISION_EVENT_TYPE, event_payload: { version: draftVersion } },
  };
}

/** True when Revisar was clicked and no draft has been posted since: the next answer is the change. */
export function isRevisionPending(thread: ThreadMessage[], botId: string): boolean {
  const marker = thread.findLast(
    (m) =>
      m.botId === botId &&
      (m.metadata?.eventType === REVISION_EVENT_TYPE || readDraftState(m.metadata) !== undefined),
  );
  return marker?.metadata?.eventType === REVISION_EVENT_TYPE;
}

/** Sent back once when the user asked for a change to the draft but Claude answered in text. */
export const repromptToRevise =
  "[Note from the bot, not written by a person] The user clicked Revisar and described the change they want. Apply it to the latest draft and call propose_draft now with the complete updated draft (title, repo and every section), keeping everything the user did not ask to change.";
