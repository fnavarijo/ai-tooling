import type { LlmClient, LlmRequest, LlmResponse, StopReason } from "@ai-tooling/llm";

/**
 * In-memory LlmClient for tests. Answers every call with a text reply ("respuesta 1",
 * "respuesta 2", ...) unless the next response was scripted with `replyNext` or `failNext`.
 */
export class FakeLlm implements LlmClient {
  readonly requests: LlmRequest[] = [];
  private readonly scripted: Array<LlmResponse | Error> = [];
  private count = 0;

  /** Scripts the next response as a reply with this text, stop reason and usage. */
  replyNext(
    text: string,
    options: { stopReason?: StopReason; input?: number; output?: number } = {},
  ): void {
    this.scripted.push(
      fakeResponse(
        text,
        options.stopReason ?? "end_turn",
        options.input ?? 100,
        options.output ?? 20,
      ),
    );
  }

  /** Scripts the next response as a call to `tool` with this input. */
  callToolNext(tool: string, input: unknown): void {
    const response = fakeResponse("", "tool_use", 100, 20);
    response.content = [
      { type: "tool_use", id: `toolu_${tool}`, name: tool, input },
    ] as unknown as LlmResponse["content"];
    this.scripted.push(response);
  }

  /** Scripts the next call to throw. */
  failNext(error: Error): void {
    this.scripted.push(error);
  }

  async createMessage(params: LlmRequest): Promise<LlmResponse> {
    this.requests.push(structuredClone(params));
    const next = this.scripted.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    this.count++;
    return fakeResponse(`respuesta ${this.count}`, "end_turn", 100, 20);
  }
}

function fakeResponse(
  text: string,
  stopReason: StopReason,
  input: number,
  output: number,
): LlmResponse {
  return {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: text === "" ? [] : [{ type: "text", text, citations: null }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: input,
      output_tokens: output,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
    },
  } as unknown as LlmResponse;
}
