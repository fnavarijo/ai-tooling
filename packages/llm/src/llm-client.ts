import Anthropic from "@anthropic-ai/sdk";

export type LlmRequest = Anthropic.MessageCreateParamsNonStreaming;
export type LlmResponse = Anthropic.Message;
export type LlmMessage = Anthropic.MessageParam;
export type StopReason = Anthropic.StopReason;
/** A tool's definition as sent to the API (name, description, input schema, `strict`). */
export type ToolDefinition = Anthropic.Tool;

/** The one Anthropic call the tool loop needs. Tests use a fake; production wraps the SDK. */
export interface LlmClient {
  createMessage(params: LlmRequest): Promise<LlmResponse>;
}

/** LlmClient over the Anthropic Messages API. */
export function createAnthropicClient(apiKey: string): LlmClient {
  const sdk = new Anthropic({ apiKey, maxRetries: 2, timeout: 5 * 60_000 });
  return {
    createMessage: (params) => sdk.messages.create(params),
  };
}
