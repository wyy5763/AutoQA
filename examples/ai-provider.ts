/**
 * AI provider integration demo (offline): shows MockAIProvider, a custom
 * AIProvider, generateStructured repair, AIAssist budget degradation and
 * env-based provider configuration. No real network call is made.
 *
 * Usage: npm run example:ai-provider
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  AIAssist,
  AICallLogger,
  AIProviderError,
  MockAIProvider,
  createAIProviderFromEnv,
  generateStructured,
  type AIProvider
} from "../src/ai/index.js";
import { getSchemaValidator } from "../src/agents/base/schema-validator.js";
import type { TraceabilityEntry } from "../src/agents/base/types.js";
import { createRunLayout } from "../src/reporting/run-layout.js";

async function main(): Promise<void> {
  const outDir = createRunLayout({ name: "ai-provider-demo" }).runRoot;
  await mkdir(outDir, { recursive: true });

  // 1. Mock provider: first response invalid JSON, second valid -> repair works.
  const validResponse = { requirements: [], unknowns: [], warnings: [] };
  const responses = ["这不是 JSON", JSON.stringify(validResponse)];
  let index = 0;
  const mock = new MockAIProvider(() => ({ content: responses[Math.min(index++, responses.length - 1)] ?? "{}", model: "mock-model" }));
  const validate = getSchemaValidator<{ requirements: unknown[] }>("ai-requirement-analysis.schema.json");
  const structured = await generateStructured(
    mock,
    { systemPrompt: "只返回 JSON", userPrompt: "分析需求：任务管理", agentType: "requirement_analysis", stage: "REQUIREMENT_ANALYSIS" },
    validate,
    { maxRepairAttempts: 2 }
  );
  console.log(`[ai-provider] repair attempts=${structured.repairAttempts} parsedOnAttempt=${structured.parsedOnAttempt}`);

  // 2. Custom AIProvider implementation.
  const custom: AIProvider = {
    name: "custom-demo",
    async generate() {
      return { content: JSON.stringify(validResponse), model: "custom-v1" };
    }
  };
  const customResult = await generateStructured(
    custom,
    { systemPrompt: "只返回 JSON", userPrompt: "输出空需求列表", agentType: "requirement_analysis", stage: "REQUIREMENT_ANALYSIS" },
    validate
  );
  console.log(`[ai-provider] custom provider ok=${Array.isArray(customResult.data.requirements)}`);

  // 3. AIAssist: advisory layer with a call budget; over-budget calls degrade.
  const assist = new AIAssist({ provider: custom, maxCalls: 1 });
  const trace: TraceabilityEntry[] = [];
  const request = {
    agentType: "requirement_analysis",
    stage: "REQUIREMENT_ANALYSIS",
    systemPrompt: "只返回 JSON",
    userPrompt: "输出空需求列表",
    schemaFile: "ai-requirement-analysis.schema.json",
    trace
  };
  const first = await assist.suggest(request);
  const second = await assist.suggest(request);
  console.log(`[ai-provider] assist statuses=${first.status},${second.status} calls=${assist.calls}`);

  // 4. Provider config comes from env only; secrets never hardcoded.
  console.log(`[ai-provider] env=none -> ${String(createAIProviderFromEnv({ env: {} }) === undefined ? "undefined (AI disabled)" : "provider")}`);
  try {
    createAIProviderFromEnv({ env: { AUTOQA_AI_PROVIDER: "openai-compatible", AUTOQA_AI_MODEL: "gpt-demo" } });
  } catch (cause) {
    if (cause instanceof AIProviderError) console.log(`[ai-provider] missing key -> ${cause.code}: ${cause.message}`);
  }

  // 5. Call logging stores metadata only (no prompt text, no secrets).
  const logger = new AICallLogger({ filePath: path.join(outDir, "ai-calls.jsonl") });
  logger.record({
    callId: "demo-call-1",
    provider: "mock",
    model: "mock-model",
    agentType: "requirement_analysis",
    stage: "REQUIREMENT_ANALYSIS",
    startedAt: new Date().toISOString(),
    durationMs: 12,
    promptChars: 42,
    responseChars: 64,
    status: "success"
  });
  console.log(`[ai-provider] call log written to ${path.join(outDir, "ai-calls.jsonl")}`);
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
});
