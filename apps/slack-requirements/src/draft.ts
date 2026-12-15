import type { ToolDefinition } from "@ai-tooling/llm";
import type { types } from "@slack/bolt";
import { z } from "zod";
import type { MessageMetadata, ThreadMessage } from "./slack-port.js";
import { strings } from "./strings.js";

/** Slack `event_type` of the draft message's metadata. Letters, digits and `_` only, or Slack drops it. */
export const DRAFT_EVENT_TYPE = "requirements_draft";

export const DRAFT_ACTIONS = {
  create: "draft_create",
  revise: "draft_revise",
  cancel: "draft_cancel",
} as const;

export type IssueLanguage = "es" | "en";

const draftInputSchema = z.object({
  title: z.string().min(1),
  repo: z.string(),
  context: z.string(),
  requirements: z.array(z.string()),
  acceptance_criteria: z.array(z.string()),
  out_of_scope: z.array(z.string()),
  decisions: z.array(z.object({ decision: z.string(), reason: z.string() })),
  open_questions: z.array(z.string()),
});

/** What the model proposes through `propose_draft`. */
export type DraftInput = z.infer<typeof draftInputSchema>;

/** Validates the tool input. `strict` guarantees the shape on the API side; this guards the code. */
export function parseDraftInput(input: unknown): DraftInput {
  return draftInputSchema.parse(input);
}

const stringList = (description: string) => ({
  type: "array",
  description,
  items: { type: "string" },
});

/** The tool the model calls to hand over the issue draft. It ends the turn; it never files anything. */
export const proposeDraftTool: ToolDefinition = {
  name: "propose_draft",
  description:
    'Submit the issue draft for the people in the thread to review. Call it when no open decision remains, or when the user asks for the ticket (e.g. "genera el ticket"); then put every unresolved point in open_questions. Never write the draft as a text reply. Write every field in the issue language given in the instructions.',
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "title",
      "repo",
      "context",
      "requirements",
      "acceptance_criteria",
      "out_of_scope",
      "decisions",
      "open_questions",
    ],
    properties: {
      title: { type: "string", description: "Short imperative issue title." },
      repo: {
        type: "string",
        description: "Target repo as owner/name, or an empty string if it is not known.",
      },
      context: {
        type: "string",
        description:
          "Why this is needed and who is affected. Self-contained: no references to the Slack thread.",
      },
      requirements: stringList("What must be true when this is done, one item each."),
      acceptance_criteria: stringList("Testable, observable checks, one item each."),
      out_of_scope: stringList("What this issue explicitly does not cover."),
      decisions: {
        type: "array",
        description: "Decisions reached in the conversation, each with its reason.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["decision", "reason"],
          properties: { decision: { type: "string" }, reason: { type: "string" } },
        },
      },
      open_questions: stringList(
        "Decisions still open. Empty unless the user asked for the ticket before the questions ran out.",
      ),
    },
  },
};

const headings = {
  es: {
    context: "Contexto / Problema",
    requirements: "Requisitos",
    acceptance: "Criterios de aceptación",
    outOfScope: "Fuera de alcance",
    decisions: "Decisiones tomadas",
    openQuestions: "Preguntas abiertas",
    origin: "Origen",
  },
  en: {
    context: "Context / Problem",
    requirements: "Requirements",
    acceptance: "Acceptance criteria",
    outOfScope: "Out of scope",
    decisions: "Decisions made",
    openQuestions: "Open questions",
    origin: "Source",
  },
} as const;

/** Renders the issue body in the fixed template (see spec, "The issue"). */
function renderBody(draft: DraftInput, language: IssueLanguage, origin: string): string {
  const h = headings[language];
  const list = (items: string[], prefix = "- ") =>
    items.map((item) => `${prefix}${item}`).join("\n");
  const sections = [
    `## ${h.context}\n${draft.context}`,
    `## ${h.requirements}\n${list(draft.requirements)}`,
    `## ${h.acceptance}\n${list(draft.acceptance_criteria, "- [ ] ")}`,
    `## ${h.outOfScope}\n${list(draft.out_of_scope)}`,
    `## ${h.decisions}\n${list(draft.decisions.map((d) => `${d.decision}: ${d.reason}`))}`,
  ];
  if (draft.open_questions.length > 0) {
    sections.push(`## ${h.openQuestions}\n${list(draft.open_questions)}`);
  }
  return `${sections.join("\n\n")}\n\n---\n${h.origin}: ${origin}`;
}

/**
 * `superseded`: a newer draft in the thread replaced this one; only the newest open draft can be filed.
 * `filing`: Crear is creating the issue; the buttons are gone, so no click can file it twice.
 */
export type DraftStatus = "draft" | "filing" | "superseded" | "filed" | "cancelled";

/** The flat draft state kept in the draft message's metadata. */
// A type alias rather than an interface, so it fits Slack's flat metadata payload type.
export type DraftState = {
  status: DraftStatus;
  /** `owner/name`, or "" while unknown. */
  repo: string;
  language: IssueLanguage;
  title: string;
  version: number;
};

export interface DraftMessage {
  /**
   * The issue body in markdown with `&`, `<` and `>` escaped for Slack: the source of truth for
   * the body. Read it back with `bodyFromSlack`.
   */
  text: string;
  blocks: types.KnownBlock[];
  metadata: { event_type: typeof DRAFT_EVENT_TYPE; event_payload: DraftState };
}

/** Builds the draft message: body in `text`, flat state in metadata, preview and buttons in blocks. */
export function draftMessage(params: {
  draft: DraftInput;
  repo: string | undefined;
  language: IssueLanguage;
  origin: string;
  version: number;
  /** Shown under the preview, e.g. why the repo the model proposed was not used. */
  note?: string;
}): DraftMessage {
  const { draft, repo, language, origin, version, note } = params;
  const body = renderBody(draft, language, origin);
  const state: DraftState = {
    status: "draft",
    repo: repo ?? "",
    language,
    title: draft.title,
    version,
  };
  return {
    text: escapeSlack(body),
    blocks: openDraftBlocks(state, body, note),
    metadata: { event_type: DRAFT_EVENT_TYPE, event_payload: state },
  };
}

/** Escapes text for a Slack message's `text`, where `&`, `<` and `>` are control characters. */
function escapeSlack(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** A link Slack wrote into stored text: `<url>`, or `<url|label>` when it linked a bare domain. */
const SLACK_LINK = /<([^<>|]*)(?:\|([^<>]*))?>/g;

/**
 * The exact body from a draft message's `text` as Slack returns it: Slack rewrites bare URLs as
 * `<url>` or `<url|label>`, and keeps `&`, `<` and `>` escaped. Since the body went out with every
 * `<` escaped, each `<…>` left is one of Slack's links and stands for the text it was made from.
 */
export function bodyFromSlack(text: string): string {
  return text
    .replace(SLACK_LINK, (_, url: string, label: string | undefined) => label ?? url)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** The preview of an open draft, with an optional note and the Crear, Revisar and Cancelar buttons. */
export function openDraftBlocks(
  state: DraftState,
  text: string,
  note?: string,
): types.KnownBlock[] {
  return [
    ...previewBlocks(state, text),
    ...(note ? [noteBlock(note)] : []),
    actionsBlock(state.version),
  ];
}

/** The preview without buttons, with a closing note, for a draft that is no longer open. */
export function closedDraftBlocks(
  state: DraftState,
  text: string,
  note: string,
): types.KnownBlock[] {
  return [...previewBlocks(state, text), noteBlock(note)];
}

function noteBlock(note: string): types.KnownBlock {
  return { type: "context", elements: [{ type: "mrkdwn", text: note }] };
}

/** Slack's limit on the text of a markdown block. */
const MARKDOWN_BLOCK_LIMIT = 12_000;

/** The body for the preview block, cut with a note when it is over Slack's limit. */
function previewText(body: string): string {
  if (body.length <= MARKDOWN_BLOCK_LIMIT) return body;
  const note = `\n\n_${strings.previewTruncated}_`;
  return `${body.slice(0, MARKDOWN_BLOCK_LIMIT - note.length)}${note}`;
}

/** Title, repo and the raw body (markdown blocks take plain markdown, unescaped). */
function previewBlocks(state: DraftState, body: string): types.KnownBlock[] {
  const repo = state.repo ? `\`${state.repo}\`` : `_${strings.repoUnknown}_`;
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${strings.draftHeading}:* ${state.title}\n*${strings.repoLabel}:* ${repo}`,
      },
    },
    { type: "markdown", text: previewText(body) },
  ];
}

function actionsBlock(version: number): types.KnownBlock {
  const button = (actionId: string, label: string, style?: "primary" | "danger") => ({
    type: "button" as const,
    action_id: actionId,
    text: { type: "plain_text" as const, text: label },
    value: String(version),
    ...(style ? { style } : {}),
  });
  return {
    type: "actions",
    block_id: "draft_actions",
    elements: [
      button(DRAFT_ACTIONS.create, strings.createButton, "primary"),
      button(DRAFT_ACTIONS.revise, strings.reviseButton),
      button(DRAFT_ACTIONS.cancel, strings.cancelButton, "danger"),
    ],
  };
}

/**
 * How a draft reads to the model on later turns. The message text is only the rendered body;
 * title and repo live in metadata, so they are spelled out for a revision to keep or change.
 */
export function draftForModel(state: DraftState, body: string): string {
  const repo = state.repo || "(unknown)";
  return `[Draft v${state.version}, ${state.status}]\nTitle: ${state.title}\nRepo: ${repo}\n\n${body}`;
}

const draftStateSchema = z.object({
  status: z.enum(["draft", "filing", "superseded", "filed", "cancelled"]),
  repo: z.string(),
  language: z.enum(["es", "en"]),
  title: z.string(),
  version: z.number(),
});

/** Reads draft state from a message's metadata; undefined if the message is not a draft. */
export function readDraftState(metadata: MessageMetadata | undefined): DraftState | undefined {
  if (metadata?.eventType !== DRAFT_EVENT_TYPE) return undefined;
  const parsed = draftStateSchema.safeParse(metadata.payload);
  return parsed.success ? parsed.data : undefined;
}

/** The draft state of `message` if it is one of our bot's drafts; undefined otherwise. */
export function ourDraft(message: ThreadMessage, botId: string): DraftState | undefined {
  return message.botId === botId ? readDraftState(message.metadata) : undefined;
}
