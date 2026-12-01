import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { LlmClient } from "./llm-client.js";
import { runToolLoop, type Tool } from "./tool-loop.js";

type Params = Anthropic.MessageCreateParamsNonStreaming;

/** Replays scripted responses and records every request it receives. */
class ScriptedClient implements LlmClient {
  readonly requests: Params[] = [];
  constructor(private readonly responses: Anthropic.Message[]) {}

  async createMessage(params: Params): Promise<Anthropic.Message> {
    // Snapshot: the loop may keep mutating its own message list after the call.
    this.requests.push(structuredClone(params));
    const next = this.responses.shift();
    if (!next) throw new Error("no scripted response left");
    return next;
  }
}

function message(
  content: Anthropic.ContentBlock[],
  stop_reason: Anthropic.StopReason,
  usage: { input: number; output: number } = { input: 10, output: 5 },
): Anthropic.Message {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason,
    stop_sequence: null,
    usage: {
      input_tokens: usage.input,
      output_tokens: usage.output,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
    },
  } as unknown as Anthropic.Message;
}

const text = (t: string) => ({ type: "text", text: t, citations: null }) as Anthropic.TextBlock;
const toolUse = (id: string, name: string, input: unknown) =>
  ({ type: "tool_use", id, name, input }) as Anthropic.ToolUseBlock;
const thinking = { type: "thinking", thinking: "", signature: "sig" } as Anthropic.ThinkingBlock;

const base = {
  model: "claude-opus-5-5",
  effort: "high" as const,
  system: "SYSTEM PROMPT",
  messages: [{ role: "user" as const, content: "Quiero exportar pedidos" }],
};

function lookupTool(run: Tool["run"]): Tool {
  return {
    definition: {
      name: "lookup",
      description: "Looks something up.",
      input_schema: { type: "object", properties: { q: { type: "string" } } },
    },
    run,
  };
}

describe("runToolLoop", () => {
  it("returns the model's text reply with its token usage", async () => {
    const client = new ScriptedClient([
      message([thinking, text("*1. ¿Quién lo usa?*")], "end_turn", { input: 120, output: 40 }),
    ]);

    const result = await runToolLoop({ ...base, client });

    expect(result).toEqual({
      outcome: "reply",
      text: "*1. ¿Quién lo usa?*",
      usage: { inputTokens: 120, outputTokens: 40 },
      toolCalls: [],
    });
  });

  it("sends the model, system prompt and effort, and nothing this model rejects", async () => {
    const client = new ScriptedClient([message([text("ok")], "end_turn")]);

    await runToolLoop({ ...base, client });

    const request = client.requests[0];
    expect(request).toMatchObject({
      model: "claude-opus-5-5",
      system: "SYSTEM PROMPT",
      output_config: { effort: "high" },
      messages: base.messages,
    });
    expect(request).not.toHaveProperty("temperature");
    expect(request).not.toHaveProperty("thinking");
    expect(request).not.toHaveProperty("tool_choice");
  });

  it("runs requested tools, feeds results back, and sums usage across calls", async () => {
    const client = new ScriptedClient([
      message(
        [thinking, toolUse("t1", "lookup", { q: "a" }), toolUse("t2", "lookup", { q: "b" })],
        "tool_use",
        {
          input: 100,
          output: 20,
        },
      ),
      message([text("Listo")], "end_turn", { input: 150, output: 30 }),
    ]);
    const tool = lookupTool(async (input) => `found ${(input as { q: string }).q}`);

    const result = await runToolLoop({ ...base, client, tools: [tool] });

    expect(result).toEqual({
      outcome: "reply",
      text: "Listo",
      usage: { inputTokens: 250, outputTokens: 50 },
      toolCalls: ["lookup", "lookup"],
    });
    expect(client.requests[0]?.tools).toEqual([tool.definition]);
    const followUp = client.requests[1]?.messages ?? [];
    // The assistant turn goes back verbatim (thinking included), then all results in one user turn.
    expect(followUp[1]).toEqual({
      role: "assistant",
      content: [thinking, toolUse("t1", "lookup", { q: "a" }), toolUse("t2", "lookup", { q: "b" })],
    });
    expect(followUp[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "found a" },
        { type: "tool_result", tool_use_id: "t2", content: "found b" },
      ],
    });
  });

  it("reports failing and unknown tools to the model as errors instead of throwing", async () => {
    const client = new ScriptedClient([
      message([toolUse("t1", "lookup", {}), toolUse("t2", "nope", {})], "tool_use"),
      message([text("Sigo sin datos")], "end_turn"),
    ]);
    const tool = lookupTool(async () => {
      throw new Error("rate limited");
    });

    const result = await runToolLoop({ ...base, client, tools: [tool] });

    expect(result.outcome).toBe("reply");
    expect(client.requests[1]?.messages[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "Error: rate limited", is_error: true },
        {
          type: "tool_result",
          tool_use_id: "t2",
          content: "Error: unknown tool nope",
          is_error: true,
        },
      ],
    });
  });

  it("reports a refusal without a reply", async () => {
    const client = new ScriptedClient([message([], "refusal")]);

    const result = await runToolLoop({ ...base, client });

    expect(result).toMatchObject({ outcome: "refusal" });
  });

  it("reports a reply cut off at max tokens", async () => {
    const client = new ScriptedClient([message([text("Pregunta 1 y")], "max_tokens")]);

    const result = await runToolLoop({ ...base, client });

    expect(result).toMatchObject({ outcome: "max_tokens" });
  });

  it("gives up after the iteration limit when the model keeps calling tools", async () => {
    const client = new ScriptedClient([
      message([toolUse("t1", "lookup", {})], "tool_use"),
      message([toolUse("t2", "lookup", {})], "tool_use"),
    ]);

    const result = await runToolLoop({
      ...base,
      client,
      tools: [lookupTool(async () => "x")],
      maxIterations: 2,
    });

    expect(result).toEqual({
      outcome: "max_iterations",
      usage: { inputTokens: 20, outputTokens: 10 },
      toolCalls: ["lookup", "lookup"],
    });
  });
});
