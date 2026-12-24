import type { AIProvider } from "./types.js";

export type MockResponder = (
  input: Parameters<AIProvider["generate"]>[0],
  index: number
) => Promise<{ content: string; usage?: { inputTokens?: number; outputTokens?: number }; model?: string }> | { content: string; usage?: { inputTokens?: number; outputTokens?: number }; model?: string };

/**
 * Deterministic in-process provider for tests and offline verification.
 * It never calls the network.
 */
export class MockAIProvider implements AIProvider {
  readonly name = "mock";
  readonly calls: Array<Parameters<AIProvider["generate"]>[0]> = [];

  constructor(private readonly responder: MockResponder) {}

  async generate(input: Parameters<AIProvider["generate"]>[0]): Promise<{ content: string; usage?: { inputTokens?: number; outputTokens?: number }; model?: string }> {
    this.calls.push(input);
    const index = this.calls.length;
    return this.responder(input, index);
  }
}
