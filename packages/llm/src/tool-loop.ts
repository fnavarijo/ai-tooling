import type Anthropic from "@anthropic-ai/sdk";
import type { LlmClient, ToolDefinition } from "./llm-client.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** A tool the model may call. `run` returns the text sent back as the tool result. */
export interface Tool {
  definition: Anthropic.Tool;
  run(input: unknown): Promise<string>;
}

export interface Usage {
  /** All input tokens, cached or not, summed over every call in the loop. */
  inputTokens: number;
  outputTokens: number;
}

export type ToolLoopResult =
  | { outcome: "reply"; text: string; usage: Usage; toolCalls: string[] }
  | { outcome: "finish"; input: unknown; usage: Usage; toolCalls: string[] }
  | { outcome: "refusal" | "max_tokens" | "max_iterations"; usage: Usage; toolCalls: string[] };

export interface ToolLoopOptions {
  client: LlmClient;
  model: string;
  /** Set explicitly: this model cannot disable thinking and defaults to medium effort. */
  effort: Effort;
  system: string;
  messages: Anthropic.MessageParam[];
  tools?: Tool[];
  /**
   * A tool that ends the loop: when the model calls it, the loop returns its input instead of
   * running it. Offered with `tool_choice: auto`, since this model rejects forced tool choice.
   */
  finishTool?: ToolDefinition;
  /**
   * When set and the model replies in text instead of calling `finishTool`, this is sent back
   * as a user turn, once, to ask it to finish.
   */
  repromptToFinish?: string;
  maxIterations?: number;
  maxTokens?: number;
}

/**
 * Calls the model until it stops asking for tools, running each requested tool in between.
 *
 * Within the loop the assistant turns are sent back verbatim (thinking blocks included) and
 * the system prompt and tool list never change, as the model requires.
 */
export async function runToolLoop(options: ToolLoopOptions): Promise<ToolLoopResult> {
  const { client, model, effort, system, tools = [], maxIterations = 8 } = options;
  const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
  const { finishTool } = options;
  const definitions = [
    ...tools.map((tool) => tool.definition),
    ...(finishTool ? [finishTool] : []),
  ];
  let reprompted = false;
  const messages = [...options.messages];
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  const toolCalls: string[] = [];

  for (let i = 0; i < maxIterations; i++) {
    const response = await client.createMessage({
      model,
      max_tokens: options.maxTokens ?? 16_000,
      system,
      output_config: { effort },
      // Caches the stable prefix (system + tools) across turns.
      cache_control: { type: "ephemeral" },
      ...(definitions.length > 0
        ? { tools: definitions, tool_choice: { type: "auto" as const } }
        : {}),
      messages,
    });
    usage.inputTokens +=
      response.usage.input_tokens +
      (response.usage.cache_read_input_tokens ?? 0) +
      (response.usage.cache_creation_input_tokens ?? 0);
    usage.outputTokens += response.usage.output_tokens;

    if (response.stop_reason === "refusal") return { outcome: "refusal", usage, toolCalls };
    if (response.stop_reason === "max_tokens") return { outcome: "max_tokens", usage, toolCalls };

    const finish = finishTool
      ? response.content.find(
          (block): block is Anthropic.ToolUseBlock =>
            block.type === "tool_use" && block.name === finishTool.name,
        )
      : undefined;
    if (finish) {
      toolCalls.push(finish.name);
      return { outcome: "finish", input: finish.input, usage, toolCalls };
    }

    if (response.stop_reason !== "tool_use" && options.repromptToFinish && !reprompted) {
      reprompted = true;
      messages.push({ role: "assistant", content: response.content });
      messages.push({ role: "user", content: options.repromptToFinish });
      continue;
    }

    if (response.stop_reason !== "tool_use") {
      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("\n")
        .trim();
      return { outcome: "reply", text, usage, toolCalls };
    }

    const uses = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    );
    messages.push({ role: "assistant", content: response.content });
    const results = await Promise.all(
      uses.map(async (use): Promise<Anthropic.ToolResultBlockParam> => {
        toolCalls.push(use.name);
        try {
          const tool = byName.get(use.name);
          if (!tool) throw new Error(`unknown tool ${use.name}`);
          return { type: "tool_result", tool_use_id: use.id, content: await tool.run(use.input) };
        } catch (error) {
          return {
            type: "tool_result",
            tool_use_id: use.id,
            content: String(error),
            is_error: true,
          };
        }
      }),
    );
    messages.push({ role: "user", content: results });
  }

  return { outcome: "max_iterations", usage, toolCalls };
}
