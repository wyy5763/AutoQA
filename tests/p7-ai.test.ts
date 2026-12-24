import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  AIAssist,
  AICallLogger,
  AIProviderError,
  AIStructuredOutputError,
  MockAIProvider,
  OpenAICompatibleProvider,
  createAIProviderFromEnv,
  generateStructured,
  extractJsonObject,
  type AIProvider,
  type AIProviderError as AIProviderErrorType
} from "../src/ai/index.js";
import { getSchemaValidator } from "../src/agents/base/schema-validator.js";
import { makeTempDir } from "./p7-helpers.js";

const validSuggestion = { requirements: [], unknowns: [], warnings: [] };
const validator = getSchemaValidator<typeof validSuggestion>("ai-requirement-analysis.schema.json");
const baseInput = {
  systemPrompt: "只返回 JSON",
  userPrompt: "分析需求：任务管理",
  agentType: "requirement_analysis",
  stage: "REQUIREMENT_ANALYSIS"
};

function jsonResponse(content: string, options: { model?: string; usage?: Record<string, number>; status?: number } = {}): Response {
  if ((options.status ?? 200) >= 400) {
    return new Response("error", { status: options.status ?? 400, statusText: "error" });
  }
  return new Response(
    JSON.stringify({
      model: options.model ?? "demo-model",
      choices: [{ message: { content } }],
      usage: options.usage ?? { prompt_tokens: 10, completion_tokens: 5 }
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

test("generateStructured repairs invalid JSON and returns validated data", async () => {
  const responses = ["不是 JSON", JSON.stringify(validSuggestion)];
  let index = 0;
  const provider = new MockAIProvider(() => ({ content: responses[Math.min(index++, responses.length - 1)] ?? "{}", model: "mock-a" }));
  const result = await generateStructured(provider, baseInput, validator, { maxRepairAttempts: 2 });
  assert.equal(result.repairAttempts, 1);
  assert.equal(result.parsedOnAttempt, 2);
  assert.deepEqual(result.data.requirements, []);
  assert.equal(provider.calls.length, 2);
  assert.match(provider.calls[1]?.userPrompt ?? "", /上一次响应无效/);
});

test("generateStructured refuses to fabricate success when repair attempts are exhausted", async () => {
  const provider = new MockAIProvider(() => ({ content: "永远不是 JSON" }));
  await assert.rejects(
    () => generateStructured(provider, baseInput, validator, { maxRepairAttempts: 1 }),
    (error: unknown) => {
      assert.ok(error instanceof AIStructuredOutputError);
      assert.equal(error.code, "INVALID_OUTPUT");
      assert.equal(error.attempts, 2);
      return true;
    }
  );
  assert.equal(provider.calls.length, 2);
});

test("generateStructured rejects schema-invalid model output after limited repairs", async () => {
  const provider = new MockAIProvider(() => ({ content: JSON.stringify({ requirements: "not-an-array", unknowns: [], warnings: [] }) }));
  await assert.rejects(
    () => generateStructured(provider, baseInput, validator, { maxRepairAttempts: 0 }),
    (error: unknown) => error instanceof AIStructuredOutputError && error.validationErrors.length > 0
  );
  assert.equal(provider.calls.length, 1);
});

test("extractJsonObject handles fenced JSON and rejects non-object JSON", () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => extractJsonObject("[1,2]"));
  assert.throws(() => extractJsonObject("no json here"));
});

test("AIAssist degrades gracefully when AI is unavailable and records trace", async () => {
  const provider: AIProvider = {
    name: "broken",
    async generate() {
      throw new AIProviderError("UNAVAILABLE", "network down");
    }
  };
  const assist = new AIAssist({ provider });
  const trace: Array<Record<string, unknown>> = [];
  const result = await assist.suggest({
    agentType: "requirement_analysis",
    stage: "REQUIREMENT_ANALYSIS",
    systemPrompt: "s",
    userPrompt: "u",
    schemaFile: "ai-requirement-analysis.schema.json",
    trace: trace as never
  });
  assert.equal(result.status, "unavailable");
  assert.equal(result.errorCode, "UNAVAILABLE");
  assert.equal(trace.length, 1);
  assert.equal(trace[0]?.artifact, "ai-suggestion");
  assert.equal(trace[0]?.aiUsed, false);
  assert.equal(assist.used, 0);
  assert.equal(assist.calls, 1);
});

test("AIAssist returns unavailable with TIMEOUT on AI timeout without throwing", async () => {
  const provider: AIProvider = {
    name: "slow",
    async generate() {
      throw new AIProviderError("TIMEOUT", "timed out after 5ms");
    }
  };
  const assist = new AIAssist({ provider });
  const result = await assist.suggest({
    agentType: "requirement_analysis",
    stage: "REQUIREMENT_ANALYSIS",
    systemPrompt: "s",
    userPrompt: "u",
    schemaFile: "ai-requirement-analysis.schema.json"
  });
  assert.equal(result.status, "unavailable");
  assert.equal(result.errorCode, "TIMEOUT");
});

test("AIAssist returns cancelled when the task signal is already aborted or provider reports CANCELLED", async () => {
  const controller = new AbortController();
  controller.abort();
  const provider = new MockAIProvider(() => ({ content: JSON.stringify(validSuggestion) }));
  const assist = new AIAssist({ provider });
  const preAborted = await assist.suggest({
    agentType: "requirement_analysis",
    stage: "REQUIREMENT_ANALYSIS",
    systemPrompt: "s",
    userPrompt: "u",
    schemaFile: "ai-requirement-analysis.schema.json",
    signal: controller.signal
  });
  assert.equal(preAborted.status, "cancelled");
  assert.equal(provider.calls.length, 0);

  const cancelling: AIProvider = {
    name: "cancel",
    async generate() {
      throw new AIProviderError("CANCELLED", "cancelled");
    }
  };
  const assist2 = new AIAssist({ provider: cancelling });
  const result = await assist2.suggest({
    agentType: "requirement_analysis",
    stage: "REQUIREMENT_ANALYSIS",
    systemPrompt: "s",
    userPrompt: "u",
    schemaFile: "ai-requirement-analysis.schema.json"
  });
  assert.equal(result.status, "cancelled");
});

test("AIAssist respects maxCalls budget and skips when no provider is configured", async () => {
  const provider = new MockAIProvider(() => ({ content: JSON.stringify(validSuggestion), model: "mock-b" }));
  const assist = new AIAssist({ provider, maxCalls: 1 });
  const request = {
    agentType: "requirement_analysis",
    stage: "REQUIREMENT_ANALYSIS",
    systemPrompt: "s",
    userPrompt: "u",
    schemaFile: "ai-requirement-analysis.schema.json"
  };
  const first = await assist.suggest(request);
  const second = await assist.suggest(request);
  assert.equal(first.status, "used");
  assert.equal(first.model, "mock-b");
  assert.equal(second.status, "budget");
  assert.equal(second.errorCode, "BUDGET_EXCEEDED");
  assert.equal(provider.calls.length, 1);
  assert.equal(assist.usage().calls, 1);

  const disabled = new AIAssist({});
  assert.equal(disabled.enabled, false);
  const skipped = await disabled.suggest(request);
  assert.equal(skipped.status, "skipped");
});

test("OpenAICompatibleProvider sends schema request, parses response and logs without prompt text or secrets", async () => {
  const dir = await makeTempDir("autoqa-ai-log-");
  const logFile = path.join(dir, "ai-calls.jsonl");
  const logger = new AICallLogger({ filePath: logFile });
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const provider = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1/",
    apiKey: "sk-very-secret-key",
    model: "demo-model",
    logger,
    sleep: async () => undefined,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(JSON.stringify(validSuggestion), { usage: { prompt_tokens: 12, completion_tokens: 8 } });
    }) as typeof fetch
  });
  const result = await provider.generate({
    ...baseInput,
    responseSchema: { type: "object" },
    callId: "call-1"
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://model.example.test/v1/chat/completions");
  const headers = calls[0]?.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer sk-very-secret-key");
  const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
  assert.equal(body.model, "demo-model");
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.equal(result.model, "demo-model");
  assert.equal(result.usage?.inputTokens, 12);
  assert.equal(logger.entries.length, 1);
  assert.equal(logger.entries[0]?.status, "success");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const logText = await readFile(logFile, "utf8");
  assert.ok(!logText.includes("sk-very-secret-key"));
  assert.ok(!logText.includes("分析需求：任务管理"));
  assert.ok(!logText.includes(JSON.stringify(validSuggestion)));
});

test("OpenAICompatibleProvider refuses prompts containing configured secrets", async () => {
  let called = 0;
  const provider = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1",
    apiKey: "sk-very-secret-key",
    model: "demo-model",
    fetchImpl: (async () => {
      called += 1;
      return jsonResponse(JSON.stringify(validSuggestion));
    }) as typeof fetch
  });
  await assert.rejects(
    () => provider.generate({ systemPrompt: "s", userPrompt: "我的密码是 sk-very-secret-key" }),
    (error: unknown) => error instanceof AIProviderError && error.code === "SECRET_DETECTED"
  );
  assert.equal(called, 0);
});

test("OpenAICompatibleProvider retries 429/5xx but not 4xx", async () => {
  let calls = 0;
  const retrying = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1",
    apiKey: "sk-test-key",
    model: "demo-model",
    maxRetries: 2,
    sleep: async () => undefined,
    fetchImpl: (async () => {
      calls += 1;
      if (calls === 1) return jsonResponse("", { status: 429 });
      if (calls === 2) return jsonResponse("", { status: 503 });
      return jsonResponse(JSON.stringify(validSuggestion));
    }) as typeof fetch
  });
  const ok = await retrying.generate(baseInput);
  assert.ok(ok.content.includes("requirements"));
  assert.equal(calls, 3);

  calls = 0;
  const badRequest = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1",
    apiKey: "sk-test-key",
    model: "demo-model",
    maxRetries: 2,
    sleep: async () => undefined,
    fetchImpl: (async () => {
      calls += 1;
      return jsonResponse("", { status: 400 });
    }) as typeof fetch
  });
  await assert.rejects(
    () => badRequest.generate(baseInput),
    (error: unknown) => error instanceof AIProviderError && error.code === "HTTP_ERROR" && error.status === 400
  );
  assert.equal(calls, 1);
});

test("OpenAICompatibleProvider reports TIMEOUT and CANCELLED without fabricating output", async () => {
  const hangingFetch = ((_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        },
        { once: true }
      );
    })) as typeof fetch;
  const timeoutProvider = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1",
    apiKey: "sk-test-key",
    model: "demo-model",
    timeoutMs: 15,
    maxRetries: 0,
    fetchImpl: hangingFetch
  });
  await assert.rejects(
    () => timeoutProvider.generate(baseInput),
    (error: unknown) => error instanceof AIProviderError && error.code === "TIMEOUT"
  );

  const controller = new AbortController();
  const cancelProvider = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1",
    apiKey: "sk-test-key",
    model: "demo-model",
    timeoutMs: 5000,
    maxRetries: 0,
    fetchImpl: hangingFetch
  });
  const pending = cancelProvider.generate({ ...baseInput, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(
    () => pending,
    (error: unknown) => error instanceof AIProviderError && error.code === "CANCELLED"
  );
});

test("OpenAICompatibleProvider rejects empty response content as INVALID_RESPONSE", async () => {
  const provider = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1",
    apiKey: "sk-test-key",
    model: "demo-model",
    maxRetries: 0,
    fetchImpl: (async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })) as typeof fetch
  });
  await assert.rejects(
    () => provider.generate(baseInput),
    (error: unknown) => error instanceof AIProviderError && error.code === "INVALID_RESPONSE"
  );
});

test("OpenAICompatibleProvider maps network failures to UNAVAILABLE", async () => {
  const provider = new OpenAICompatibleProvider({
    baseUrl: "https://model.example.test/v1",
    apiKey: "sk-test-key",
    model: "demo-model",
    maxRetries: 0,
    fetchImpl: (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch
  });
  await assert.rejects(
    () => provider.generate(baseInput),
    (error: unknown) => error instanceof AIProviderError && error.code === "UNAVAILABLE"
  );
});

test("createAIProviderFromEnv supports none/mock/openai-compatible and validates configuration", () => {
  assert.equal(createAIProviderFromEnv({ env: {} }), undefined);
  assert.equal(createAIProviderFromEnv({ env: { AUTOQA_AI_PROVIDER: "none" } }), undefined);
  assert.throws(
    () => createAIProviderFromEnv({ env: { AUTOQA_AI_PROVIDER: "mock" } }),
    (error: unknown) => error instanceof AIProviderError && error.code === "NOT_CONFIGURED"
  );
  const mock = createAIProviderFromEnv({
    env: { AUTOQA_AI_PROVIDER: "mock" },
    mockResponder: () => ({ content: JSON.stringify(validSuggestion) })
  });
  assert.ok(mock instanceof MockAIProvider);
  assert.throws(
    () => createAIProviderFromEnv({ env: { AUTOQA_AI_PROVIDER: "openai-compatible", AUTOQA_AI_MODEL: "m" } }),
    (error: unknown) => error instanceof AIProviderError && error.code === "NOT_CONFIGURED"
  );
  assert.throws(
    () => createAIProviderFromEnv({ env: { AUTOQA_AI_PROVIDER: "openai-compatible", AUTOQA_AI_API_KEY: "k" } }),
    (error: unknown) => error instanceof AIProviderError && error.code === "NOT_CONFIGURED"
  );
  const real = createAIProviderFromEnv({
    env: {
      AUTOQA_AI_PROVIDER: "openai-compatible",
      AUTOQA_AI_API_KEY: "k-demo",
      AUTOQA_AI_MODEL: "demo-model",
      AUTOQA_AI_BASE_URL: "https://model.example.test/v1"
    }
  });
  assert.equal(real?.name, "openai-compatible");
  assert.throws(
    () => createAIProviderFromEnv({ env: { AUTOQA_AI_PROVIDER: "unknown-mode" } }),
    (error: unknown) => error instanceof AIProviderError && error.code === "NOT_CONFIGURED"
  );
});

export type { AIProviderErrorType };
