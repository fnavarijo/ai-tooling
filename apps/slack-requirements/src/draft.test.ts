import { describe, expect, it } from "vitest";
import {
  bodyFromSlack,
  DRAFT_EVENT_TYPE,
  type DraftInput,
  draftMessage,
  parseDraftInput,
  proposeDraftTool,
  readDraftState,
} from "./draft.js";
import { strings } from "./strings.js";

const draft: DraftInput = {
  title: "Exportar pedidos a CSV",
  repo: "acme/foody",
  context: "Soporte copia los pedidos a mano cada semana.",
  requirements: ["Un botón exporta los pedidos filtrados", "El archivo es CSV en UTF-8"],
  acceptance_criteria: [
    "Al pulsar Exportar se descarga un CSV",
    "El CSV incluye id, fecha y total",
  ],
  out_of_scope: ["Exportar a Excel"],
  decisions: [{ decision: "Solo CSV", reason: "todas las herramientas lo leen" }],
  open_questions: [],
};

const origin = "https://acme.slack.com/archives/C1/p1001";

describe("draftMessage", () => {
  it("renders the body with the fixed Spanish template and the Slack origin link", () => {
    const { text } = draftMessage({
      draft,
      repo: "acme/foody",
      language: "es",
      origin,
      version: 1,
    });

    expect(text).toBe(`## Contexto / Problema
Soporte copia los pedidos a mano cada semana.

## Requisitos
- Un botón exporta los pedidos filtrados
- El archivo es CSV en UTF-8

## Criterios de aceptación
- [ ] Al pulsar Exportar se descarga un CSV
- [ ] El CSV incluye id, fecha y total

## Fuera de alcance
- Exportar a Excel

## Decisiones tomadas
- Solo CSV: todas las herramientas lo leen

---
Origen: ${origin}`);
  });

  it("lists open questions only when there are some", () => {
    const { text } = draftMessage({
      draft: { ...draft, open_questions: ["¿Quién puede exportar?", "¿Límite de filas?"] },
      repo: "acme/foody",
      language: "es",
      origin,
      version: 1,
    });

    expect(text).toContain(`## Decisiones tomadas
- Solo CSV: todas las herramientas lo leen

## Preguntas abiertas
- ¿Quién puede exportar?
- ¿Límite de filas?

---
Origen: ${origin}`);
  });

  it("uses English headings for English repos", () => {
    const { text } = draftMessage({
      draft,
      repo: "acme/foody",
      language: "en",
      origin,
      version: 1,
    });

    expect(text.match(/^## .*/gm)).toEqual([
      "## Context / Problem",
      "## Requirements",
      "## Acceptance criteria",
      "## Out of scope",
      "## Decisions made",
    ]);
    expect(text.endsWith(`---\nSource: ${origin}`)).toBe(true);
  });

  it("keeps flat draft state in the message metadata", () => {
    const { metadata } = draftMessage({
      draft,
      repo: "acme/foody",
      language: "es",
      origin,
      version: 2,
    });

    expect(metadata).toEqual({
      event_type: "requirements_draft",
      event_payload: {
        status: "draft",
        repo: "acme/foody",
        language: "es",
        title: "Exportar pedidos a CSV",
        version: 2,
      },
    });
  });

  it("previews the title, target repo and body, with Crear, Revisar and Cancelar buttons", () => {
    const { blocks, text } = draftMessage({
      draft,
      repo: "acme/foody",
      language: "es",
      origin,
      version: 1,
    });

    expect(JSON.stringify(blocks)).toContain("Exportar pedidos a CSV");
    expect(JSON.stringify(blocks)).toContain("acme/foody");
    expect(blocks).toContainEqual({ type: "markdown", text });
    const actions = blocks.find((b) => b.type === "actions");
    expect(actions).toMatchObject({
      elements: [
        { action_id: "draft_create", text: { text: "Crear" } },
        { action_id: "draft_revise", text: { text: "Revisar" } },
        { action_id: "draft_cancel", text: { text: "Cancelar" } },
      ],
    });
  });

  it("escapes &, < and > in text, and previews the raw body", () => {
    const context = "Usa &lt; tal cual, <b>negrita</b>, a < b & c";
    const { text, blocks } = draftMessage({
      draft: { ...draft, context },
      repo: "acme/foody",
      language: "es",
      origin,
      version: 1,
    });

    expect(text).toContain("Usa &amp;lt; tal cual, &lt;b&gt;negrita&lt;/b&gt;, a &lt; b &amp; c");
    expect(JSON.stringify(blocks)).toContain(JSON.stringify(context).slice(1, -1));
  });

  it("cuts only the preview past Slack's markdown block limit, saying so; text keeps the whole body", () => {
    const context = "x".repeat(13_000);
    const { text, blocks } = draftMessage({
      draft: { ...draft, context },
      repo: "acme/foody",
      language: "es",
      origin,
      version: 1,
    });

    const preview = blocks.find((b) => b.type === "markdown") as { text: string };
    expect(preview.text.length).toBeLessThanOrEqual(12_000);
    expect(preview.text).toContain(strings.previewTruncated);
    expect(text).toContain(context);
  });

  it("says so in the preview when the repo is not known yet", () => {
    const { blocks, metadata } = draftMessage({
      draft,
      repo: undefined,
      language: "es",
      origin,
      version: 1,
    });

    expect(JSON.stringify(blocks)).toContain("sin definir");
    expect(metadata.event_payload.repo).toBe("");
  });
});

describe("bodyFromSlack", () => {
  it("undoes Slack's escaping and its link rewriting exactly", () => {
    expect(
      bodyFromSlack(
        "Usa &amp;lt; y &lt;b&gt;, ver <https://acme.dev/x?a=1&amp;b=2> o <http://acme.dev|acme.dev>; a &lt; b &amp; c",
      ),
    ).toBe("Usa &lt; y <b>, ver https://acme.dev/x?a=1&b=2 o acme.dev; a < b & c");
  });
});

describe("readDraftState", () => {
  it("reads back the state written by draftMessage", () => {
    const { metadata } = draftMessage({
      draft,
      repo: "acme/foody",
      language: "es",
      origin,
      version: 3,
    });

    expect(
      readDraftState({ eventType: metadata.event_type, payload: metadata.event_payload }),
    ).toEqual({
      status: "draft",
      repo: "acme/foody",
      language: "es",
      title: "Exportar pedidos a CSV",
      version: 3,
    });
  });

  it("ignores metadata that is not a draft", () => {
    expect(readDraftState({ eventType: "other", payload: { status: "draft" } })).toBeUndefined();
    expect(readDraftState(undefined)).toBeUndefined();
    expect(
      readDraftState({ eventType: DRAFT_EVENT_TYPE, payload: { status: "weird" } }),
    ).toBeUndefined();
  });
});

describe("proposeDraftTool", () => {
  it("is strict, with every object closed and every property required", () => {
    expect(proposeDraftTool.name).toBe("propose_draft");
    expect(proposeDraftTool.strict).toBe(true);
    const check = (schema: Record<string, unknown>) => {
      if (schema.type === "object") {
        expect(schema.additionalProperties).toBe(false);
        const properties = schema.properties as Record<string, Record<string, unknown>>;
        expect(schema.required).toEqual(Object.keys(properties));
        for (const child of Object.values(properties)) check(child);
      }
      if (schema.type === "array") check(schema.items as Record<string, unknown>);
    };
    check(proposeDraftTool.input_schema as Record<string, unknown>);
  });

  it("accepts the input it describes and rejects anything else", () => {
    expect(parseDraftInput(draft)).toEqual(draft);
    expect(() => parseDraftInput({ ...draft, title: undefined })).toThrow();
  });
});
