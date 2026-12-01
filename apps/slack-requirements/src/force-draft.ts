// A verb that asks for something to be produced, then within a few words the thing: the ticket.
// Spanish and English, with or without a pronoun ("hazme", "générame") or an article in between.
const forcePhrase =
  /\b(?:genera|generá|génera|crea|creá|haz|hace|hacé|escribe|escribí|redacta|redactá|arma|armá|generate|create|write|make|draft)\S*(?:\s+\S+){0,3}?\s+(?:el\s+|la\s+|un\s+|una\s+|the\s+|a\s+)?(?:ticket|issue|borrador|draft)\b/i;

/** True when the user asks for the draft now, e.g. "genera el ticket". */
export function asksForDraft(text: string): boolean {
  return forcePhrase.test(text);
}

/** Sent back once when the user asked for the draft but Claude answered in text instead. */
export const repromptToDraft =
  "[Note from the bot, not written by a person] The user asked for the ticket now. Do not ask more questions: call propose_draft now, and list every decision that is still open in open_questions.";
