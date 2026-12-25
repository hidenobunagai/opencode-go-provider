import * as vscode from "vscode";
import fs from "node:fs";
import path from "node:path";
import { fetchWithRetry, streamChatCompletion } from "../src/api";
import { REASONING_CONTENT_WORKAROUND_MODELS, THINKING_MODELS } from "../src/constants";
import * as outputChannel from "../src/output-channel";
import { OcGoChatModelProvider } from "../src/provider";
import { FALLBACK_MODELS, inferModelInfo } from "../src/types";

jest.mock("../src/api", () => ({
  streamChatCompletion: jest.fn(),
  fetchWithRetry: jest.fn(),
}));

jest.mock("vscode", () => ({
  SecretStorage: class {},
  LanguageModelChatMessageRole: { User: 1, Assistant: 2, System: 0 },
  LanguageModelChatToolMode: { Auto: 1, Required: 2 },
  LanguageModelTextPart: class {
    constructor(public value: string) {}
  },
  LanguageModelToolCallPart: class {
    constructor(
      public callId: string,
      public name: string,
      public input: Record<string, unknown>,
    ) {}
  },
  LanguageModelToolResultPart: class {
    constructor(
      public callId: string,
      public content: unknown[],
    ) {}
  },
  window: {
    createOutputChannel: jest.fn(() => ({
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn(),
    })),
    showInputBox: jest.fn(),
  },
  workspace: {
    workspaceFolders: undefined,
  },
  LanguageModelError: {
    NoPermissions: (msg: string) => new Error(msg),
    NotFound: (msg: string) => new Error(msg),
    Blocked: (msg: string) => new Error(msg),
  },
  CancellationError: class extends Error {},
  EventEmitter: class {
    event = jest.fn();
    fire = jest.fn();
  },
  Memento: class {},
}));

describe("OcGoChatModelProvider", () => {
  let secrets: vscode.SecretStorage;
  let provider: OcGoChatModelProvider;

  beforeEach(() => {
    jest.clearAllMocks();
    secrets = {
      get: jest.fn(),
      store: jest.fn(),
      delete: jest.fn(),
      onDidChange: jest.fn(),
    } as unknown as vscode.SecretStorage;
    provider = new OcGoChatModelProvider(secrets, "test-ua");
    ((vscode as any).window.showInputBox as jest.Mock).mockResolvedValue(undefined);
  });

  it("provideLanguageModelChatInformation returns bundled fallback models", async () => {
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };
    const infos = await provider.provideLanguageModelChatInformation(
      { silent: true } as any,
      token as any,
    );
    expect(infos.length).toBeGreaterThan(0);
    expect(infos[0].name).toBeDefined();
  });

  it("correctly identifies model capabilities via Map lookup", async () => {
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };
    const infos = await provider.provideLanguageModelChatInformation(
      { silent: true } as any,
      token as any,
    );
    const deepseekPro = infos.find((i: any) => i.id === "deepseek-v4-pro");
    expect(deepseekPro).toBeDefined();
    expect(deepseekPro?.maxOutputTokens).toBe(384000);

    const kimi = infos.find((i: any) => i.id === "kimi-k2.6");
    expect(kimi).toBeDefined();
    expect(kimi?.maxOutputTokens).toBe(65536);

    const kimiK3 = infos.find((i: any) => i.id === "kimi-k3");
    expect(kimiK3).toBeDefined();
    expect(kimiK3?.maxOutputTokens).toBe(1048576);
    expect(kimiK3?.maxInputTokens).toBe(1048576 - 65536);

    const grok45 = infos.find((i: any) => i.id === "grok-4.5");
    expect(grok45).toBeDefined();
    expect(grok45?.maxOutputTokens).toBe(500000);
    expect(grok45?.maxInputTokens).toBe(500000 - 65536);

    const missing = infos.find((i: any) => i.id === "nonexistent-model");
    expect(missing).toBeUndefined();
  });

  it("syncs a configured API key from provider configuration", async () => {
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatInformation(
      { silent: true, configuration: { apiKey: " configured-api-key " } } as any,
      token as any,
    );

    expect(secrets.store).toHaveBeenCalledWith("opencode-go.apiKey", "configured-api-key");
  });

  it("clears the compatibility secret when configured API key is removed", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("stale-api-key");

    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatInformation(
      { silent: true, configuration: { apiKey: "   " } } as any,
      token as any,
    );

    expect(secrets.delete).toHaveBeenCalledWith("opencode-go.apiKey");
  });

  it("preserves the compatibility secret when configuration omits apiKey", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("stored-api-key");

    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatInformation(
      { silent: true, configuration: {} } as any,
      token as any,
    );

    expect(secrets.delete).not.toHaveBeenCalled();
    expect(secrets.store).not.toHaveBeenCalled();
  });

  it("provideLanguageModelChatInformation returns empty array on cancellation", async () => {
    const token = {
      isCancellationRequested: true,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };
    const infos = await provider.provideLanguageModelChatInformation(
      { silent: true } as any,
      token as any,
    );
    expect(infos).toEqual([]);
  });

  it("dynamically fetches models and infers capabilities", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");
    const mockModelsResponse = {
      data: [
        { id: "kimi-k3-vision" },
        { id: "deepseek-v5-pro" },
        { id: "minimax-m5" },
        { id: "grok-4.5-preview" },
        { id: "muse-spark-1.2-contributor" },
      ],
    };
    const savedFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => mockModelsResponse,
    } as any);

    try {
      const token = {
        isCancellationRequested: false,
        onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
      };

      const infos = await provider.provideLanguageModelChatInformation(
        { silent: true } as any,
        token as any,
      );

      expect(global.fetch).toHaveBeenCalled();
      expect(infos.length).toBe(5);

      const kimi = infos.find((i: any) => i.id === "kimi-k3-vision");
      expect(kimi).toBeDefined();
      expect(kimi?.capabilities?.imageInput).toBe(true); // kimi starts with kimi- is inferred as vision
      expect(kimi?.maxOutputTokens).toBe(131072);
      expect(kimi?.maxInputTokens).toBe(1048576 - 65536);

      const deepseek = infos.find((i: any) => i.id === "deepseek-v5-pro");
      expect(deepseek).toBeDefined();
      expect(deepseek?.maxOutputTokens).toBe(384000);

      const minimax = infos.find((i: any) => i.id === "minimax-m5");
      expect(minimax).toBeDefined();
      expect(minimax?.maxOutputTokens).toBe(131072);
      expect(minimax?.tooltip).toContain("Anthropic format");

      const grok = infos.find((i: any) => i.id === "grok-4.5-preview");
      expect(grok).toBeDefined();
      expect(grok?.capabilities?.imageInput).toBe(true);
      expect(grok?.maxOutputTokens).toBe(500000);
      expect(grok?.maxInputTokens).toBe(500000 - 65536);

      const muse = infos.find((i: any) => i.id === "muse-spark-1.2-contributor");
      expect(muse).toBeDefined();
      expect(muse?.capabilities?.imageInput).toBe(true);
      expect(muse?.capabilities?.toolCalling).toBe(true);
      expect(muse?.maxOutputTokens).toBe(131072);
      expect(muse?.maxInputTokens).toBe(1048576 - 65536);
      expect(muse?.tooltip).toContain("Responses format");
    } finally {
      global.fetch = savedFetch;
    }
  });

  it("falls back to static models if dynamic fetch fails", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");
    const savedFetch = global.fetch;
    global.fetch = jest.fn().mockRejectedValue(new Error("Network error"));

    try {
      const token = {
        isCancellationRequested: false,
        onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
      };

      const infos = await provider.provideLanguageModelChatInformation(
        { silent: true } as any,
        token as any,
      );

      expect(infos.length).toBeGreaterThan(0);
      // GLM-5 is in fallback models
      const glm = infos.find((i: any) => i.id === "glm-5");
      expect(glm).toBeDefined();
    } finally {
      global.fetch = savedFetch;
    }
  });

  it("passes an abort signal with a timeout to the model-list fetch", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");
    const savedFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: "kimi-k3" }] }),
    } as any);

    try {
      const token = {
        isCancellationRequested: false,
        onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
      };
      await provider.provideLanguageModelChatInformation({ silent: true } as any, token as any);
      expect(global.fetch).toHaveBeenCalled();
      const init = (global.fetch as jest.Mock).mock.calls.at(-1)?.[1];
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal?.aborted).toBe(false);
    } finally {
      global.fetch = savedFetch;
    }
  });

  it("de-duplicates concurrent model-list fetches and refetches after completion", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");
    const savedFetch = global.fetch;
    let releaseFetch: (() => void) | undefined;
    global.fetch = jest.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseFetch = () =>
            resolve({ ok: true, json: async () => ({ data: [{ id: "kimi-k3" }] }) } as any);
        }),
    ) as any;

    try {
      provider.fireModelInfoChanged();
      provider.fireModelInfoChanged();
      // Let both triggers reach the fetch layer.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(global.fetch).toHaveBeenCalledTimes(1);

      releaseFetch?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      // After the in-flight fetch settles, a new trigger fetches again.
      provider.fireModelInfoChanged();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(global.fetch).toHaveBeenCalledTimes(2);
      releaseFetch?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      global.fetch = savedFetch;
    }
  });

  it("provideLanguageModelChatResponse streams text parts", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "Hello" } }] };
      yield { choices: [{ delta: { content: " world" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledWith(
      "test-key",
      expect.objectContaining({ model: "kimi-k2.6", stream: true }),
      expect.any(AbortSignal),
      "test-ua",
    );
    expect(progress.report).toHaveBeenCalledTimes(1);
    expect(progress.report).toHaveBeenCalledWith(expect.objectContaining({ value: "Hello world" }));
  });

  it("throws when message exceeds token limit", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await expect(
      provider.provideLanguageModelChatResponse(
        { id: "kimi-k2.6", maxInputTokens: 1, maxOutputTokens: 65536 } as any,
        [
          {
            role: 1,
            content: [{ value: "This is a very long message that exceeds the token limit" }],
          },
        ] as any,
        { modelOptions: {} } as any,
        progress,
        token as any,
      ),
    ).rejects.toThrow("Message exceeds token limit");
  });

  it("throws when message exceeds token limit due to large tool result", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    const largeContent = "console.log('output');\n".repeat(500);
    const messages = [
      {
        role: 1,
        content: [
          new (vscode as any).LanguageModelToolResultPart("call_1", [
            new (vscode as any).LanguageModelTextPart(largeContent),
          ]),
        ],
      },
    ];

    await expect(
      provider.provideLanguageModelChatResponse(
        { id: "kimi-k2.6", maxInputTokens: 50, maxOutputTokens: 65536 } as any,
        messages as any,
        { modelOptions: {} } as any,
        progress,
        token as any,
      ),
    ).rejects.toThrow("Message exceeds token limit");
  });

  it("prompts for an API key during chat and continues the request when one is provided", async () => {
    (secrets.get as jest.Mock).mockResolvedValue(undefined);
    ((vscode as any).window.showInputBox as jest.Mock).mockResolvedValue("new-api-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "Hello from OpenCode Go" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    expect((vscode as any).window.showInputBox).toHaveBeenCalled();
    expect(secrets.store).toHaveBeenCalledWith("opencode-go.apiKey", "new-api-key");
    expect(streamChatCompletion).toHaveBeenCalledWith(
      "new-api-key",
      expect.objectContaining({ model: "kimi-k2.6", stream: true }),
      expect.any(AbortSignal),
      "test-ua",
    );
    expect(progress.report).toHaveBeenCalledWith(
      expect.objectContaining({ value: "Hello from OpenCode Go" }),
    );
  });

  it("uses a configured API key from model configuration without prompting", async () => {
    (secrets.get as jest.Mock).mockResolvedValue(undefined);

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "Hello from configuration" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {}, modelConfiguration: { apiKey: "configured-api-key" } } as any,
      progress,
      token as any,
    );

    expect((vscode as any).window.showInputBox).not.toHaveBeenCalled();
    expect(secrets.store).toHaveBeenCalledWith("opencode-go.apiKey", "configured-api-key");
    expect(streamChatCompletion).toHaveBeenCalledWith(
      "configured-api-key",
      expect.objectContaining({ model: "kimi-k2.6", stream: true }),
      expect.any(AbortSignal),
      "test-ua",
    );
  });

  it("falls back to provider configuration when model configuration has no API key", async () => {
    (secrets.get as jest.Mock).mockResolvedValue(undefined);

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "Hello from provider configuration" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        configuration: { apiKey: "provider-api-key" },
        modelConfiguration: {},
      } as any,
      progress,
      token as any,
    );

    expect((vscode as any).window.showInputBox).not.toHaveBeenCalled();
    expect(streamChatCompletion).toHaveBeenCalledWith(
      "provider-api-key",
      expect.objectContaining({ model: "kimi-k2.6", stream: true }),
      expect.any(AbortSignal),
      "test-ua",
    );
  });

  it("returns setup guidance in chat when no API key is available", async () => {
    (secrets.get as jest.Mock).mockResolvedValue(undefined);
    ((vscode as any).window.showInputBox as jest.Mock).mockResolvedValue(undefined);

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).not.toHaveBeenCalled();
    expect(progress.report).toHaveBeenCalledWith(
      expect.objectContaining({ value: expect.stringContaining("OpenCode Go API key") }),
    );
  });

  it("streams tool call parts", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"city": "Tokyo"}' },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports.length).toBe(1);
    expect(toolCallReports[0][0].callId).toBe("call_1");
    expect(toolCallReports[0][0].name).toBe("get_weather");
    expect(toolCallReports[0][0].input).toEqual({ city: "Tokyo" });
  });

  it("streams Anthropic text deltas from raw JSON lines", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("{}\n"));
        controller.enqueue(
          encoder.encode(
            '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n',
          ),
        );
        controller.enqueue(
          encoder.encode(
            '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}\n',
          ),
        );
        controller.enqueue(
          encoder.encode(
            '{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":1,"output_tokens":2}}\n',
          ),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n"));
        controller.close();
      },
    });

    const mockResponse = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
      body: stream,
    };

    (require("../src/api").fetchWithRetry as jest.Mock).mockResolvedValue(mockResponse);

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "minimax-m2.7", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string")
      .join("");

    expect(emittedText).toBe("Hello world");
  });

  it("parses DeepSeek XML-style tool calls from OpenAI text deltas", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              content:
                'I\'ll start by understanding the provider\'s capabilities.\n\n<tool_calls>\n<tool_call name="Skill">\n<tool_parameter name="skill">using-super',
            },
          },
        ],
      };
      yield {
        choices: [
          {
            delta: {
              content: "powers</tool_parameter>\n</tool_call>\n</tool_calls>",
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "Skill",
            description: "Load a skill",
            inputSchema: {
              type: "object",
              properties: { skill: { type: "string" } },
              required: ["skill"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string")
      .join("");
    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);

    expect(emittedText).toBe("I'll start by understanding the provider's capabilities.\n\n");
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].name).toBe("Skill");
    expect(toolCallReports[0][0].input).toEqual({ skill: "using-superpowers" });
  });

  it("anchors DeepSeek OpenAI system prompts with provider identity guidance", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: (vscode as any).LanguageModelChatMessageRole.System,
          content: [
            new vscode.LanguageModelTextPart("You are Claude Code running inside Anthropic tools."),
          ],
        },
        {
          role: vscode.LanguageModelChatMessageRole.User,
          content: [new vscode.LanguageModelTextPart("Who are you?")],
        },
      ] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    const systemMessages = requestBody.messages.filter((message: any) => message.role === "system");

    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0].content).not.toContain(
      "You are Claude Code running inside Anthropic tools.",
    );
    expect(systemMessages[0].content).toContain(
      "You are GitHub Copilot using the OpenCode Go provider",
    );
    expect(systemMessages[0].content).toContain("DeepSeek V4 Flash");
    expect(systemMessages[0].content).toContain(
      "Answer identity/model questions as GitHub Copilot",
    );
    expect(systemMessages[0].content).not.toContain("Claude");
    expect(systemMessages[0].content).not.toContain("Anthropic tools");
  });

  it("adds DeepSeek-specific grounding guidance when tools are available", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-pro", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: vscode.LanguageModelChatMessageRole.User,
          content: [
            new vscode.LanguageModelTextPart(
              "まずワークスペース一覧を見てから最新ファイルを読んで要約して",
            ),
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "list_dir",
            description: "List a directory",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          },
          {
            name: "read_file",
            description: "Read a file",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    const systemMessages = requestBody.messages.filter((message: any) => message.role === "system");

    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0].content).toContain(
      "Use tools to inspect workspace state before answering.",
    );
    expect(systemMessages[0].content).toContain(
      "Never claim to have read files or listed directories without calling the corresponding tool first.",
    );
    expect(systemMessages[0].content).toContain(
      "If tool use is needed, emit the tool call directly.",
    );
    expect(systemMessages[0].content).toContain(
      "Base claims only on tool outputs you actually received.",
    );
    expect(systemMessages[0].content).toContain(
      "For read_file, always provide filePath and line ranges from editor context.",
    );
    expect(systemMessages[0].content).toContain(
      "Do not treat planning output as evidence about workspace structure or file contents.",
    );
  });

  it("adds tool grounding guidance for non-DeepSeek models too", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: vscode.LanguageModelChatMessageRole.User,
          content: [
            new vscode.LanguageModelTextPart(
              "まずワークスペース一覧を見てから最新ファイルを読んで要約して",
            ),
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "list_dir",
            description: "List a directory",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          },
          {
            name: "read_file",
            description: "Read a file",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    const systemMessages = requestBody.messages.filter((message: any) => message.role === "system");

    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0].content).toContain(
      "For read_file, always provide filePath and line ranges from editor context.",
    );
    expect(systemMessages[0].content).toContain("If unknown, ask.");
  });

  it("logs outgoing OpenAI requests for DeepSeek models", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const prevDebug = process.env.OPENCODE_GO_DEBUG;
    process.env.OPENCODE_GO_DEBUG = "1";

    const debugSpy = jest.spyOn(outputChannel, "debugLog").mockImplementation(() => undefined);
    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: vscode.LanguageModelChatMessageRole.User, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    expect(debugSpy).toHaveBeenCalledWith(
      "Outgoing request messages",
      expect.objectContaining({
        messages: expect.any(Array),
        tools: expect.any(Array),
        tool_choice: "auto",
      }),
    );

    process.env.OPENCODE_GO_DEBUG = prevDebug;
    debugSpy.mockRestore();
  });

  it("emits text that appears before a tool call in the same response", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "Let me check " } }] };
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    expect(progress.report.mock.calls).toHaveLength(2);
    expect(progress.report.mock.calls[0][0]).toEqual(
      expect.objectContaining({ value: "Let me check " }),
    );
    expect(progress.report.mock.calls[1][0]).toEqual(
      expect.objectContaining({ callId: "call_1", name: "get_weather" }),
    );
  });

  it("emits text that appears after a tool call in the same response", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
                },
              ],
            },
          },
        ],
      };
      yield { choices: [{ delta: { content: "Now I have the weather." } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    expect(progress.report.mock.calls).toHaveLength(2);
    expect(progress.report.mock.calls[0][0]).toEqual(
      expect.objectContaining({ callId: "call_1", name: "get_weather" }),
    );
    expect(progress.report.mock.calls[1][0]).toEqual(
      expect.objectContaining({ value: "Now I have the weather." }),
    );
  });

  it("sends required tool choice when tool mode requires a tool", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
        toolMode: 2,
      } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    expect(requestBody.tool_choice).toBe("required");
  });

  it("sends Qwen fixed temperature 0.55 and top_p 1 (CLI sampling parity)", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "qwen3.7-max", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    expect(requestBody.temperature).toBe(0.55);
    expect(requestBody.top_p).toBe(1);
  });

  it("does not send temperature/top_p when the model has no fixed sampling values", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-pro", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    expect(requestBody.temperature).toBeUndefined();
    expect(requestBody.top_p).toBeUndefined();
  });

  it("sends max_tokens (not max_completion_tokens) for thinking models", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: { max_tokens: 8192 } } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    // 16K floor for thinking models lifts the 8192 request up to 16384.
    expect(requestBody.max_tokens).toBe(16384);
    expect(requestBody.max_completion_tokens).toBeUndefined();
  });

  it("routes DeepSeek tool calls through chat completions with explicit auto tool choice", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());
    global.fetch = jest.fn();

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-pro", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    expect(requestBody).toEqual(
      expect.objectContaining({
        model: "deepseek-v4-pro",
        tool_choice: "auto",
        tools: expect.arrayContaining([
          expect.objectContaining({
            type: "function",
            function: expect.objectContaining({ name: "get_weather" }),
          }),
        ]),
      }),
    );
  });

  it("maps DeepSeek max thinking variants to max reasoning_effort (per-model, no xhigh alias)", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-pro", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {}, modelConfiguration: { reasoningEffort: "max" } } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    expect(requestBody).toEqual(
      expect.objectContaining({
        model: "deepseek-v4-pro",
        reasoning_effort: "max",
      }),
    );
  });

  it("reduces DeepSeek Flash reasoning_effort across retries without emitting retry progress text", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    let attempt = 0;
    (streamChatCompletion as jest.Mock).mockImplementation(() => {
      attempt += 1;
      return (async function* () {
        if (attempt < 3) {
          yield { choices: [{ delta: { reasoning_content: "thinking" } }] };
          return;
        }

        yield { choices: [{ delta: { content: "done" } }] };
      })();
    });

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {}, modelConfiguration: { reasoningEffort: "max" } } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(3);
    expect(
      (streamChatCompletion as jest.Mock).mock.calls.map((call) => call[1]?.reasoning_effort),
    ).toEqual(["max", "high", "low"]);

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string");

    expect(emittedText).toEqual([
      "\n> **[思考プロセス (Thinking Process)]**\n> ",
      "thinking",
      "\n\n---\n\n",
      "\n> **[思考プロセス (Thinking Process)]**\n> ",
      "thinking",
      "\n\n---\n\n",
      "done",
    ]);
  });

  it("returns a fallback text when all DeepSeek retries end with reasoning-only output", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");
    const captureSpy = jest.spyOn(outputChannel, "captureLog").mockImplementation(() => undefined);

    (streamChatCompletion as jest.Mock).mockImplementation(() => {
      return (async function* () {
        yield { choices: [{ delta: { reasoning_content: "thinking" } }] };
      })();
    });

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {}, modelConfiguration: { reasoningEffort: "max" } } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(4);

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string");

    expect(emittedText).toEqual([
      "\n> **[思考プロセス (Thinking Process)]**\n> ",
      "thinking",
      "\n\n---\n\n",
      "\n> **[思考プロセス (Thinking Process)]**\n> ",
      "thinking",
      "\n\n---\n\n",
      "\n> **[思考プロセス (Thinking Process)]**\n> ",
      "thinking",
      "\n\n---\n\n",
      "\n> **[思考プロセス (Thinking Process)]**\n> ",
      "thinking",
      "\n\n---\n\n",
      "The model completed internal reasoning but returned no visible response. Please retry. If this keeps happening, try a lower reasoning setting.",
    ]);

    expect(captureSpy).toHaveBeenCalledWith(
      "OpenAI exhausted no-output retries",
      expect.objectContaining({
        model: "deepseek-v4-flash",
        attempts: expect.arrayContaining([
          expect.objectContaining({
            attempt: 1,
            requestBody: expect.objectContaining({
              model: "deepseek-v4-flash",
              reasoning_effort: "max",
            }),
          }),
          expect.objectContaining({
            attempt: 4,
            requestBody: expect.objectContaining({
              model: "deepseek-v4-flash",
              reasoning_effort: "low",
            }),
          }),
        ]),
      }),
    );

    captureSpy.mockRestore();
  });

  it("returns a fallback text when the model yields no visible output at all", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {};
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string");

    expect(emittedText).toEqual(["The model returned no visible response. Please retry."]);
  });

  it("retries silent DeepSeek responses before succeeding", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    let attempt = 0;
    (streamChatCompletion as jest.Mock).mockImplementation(() => {
      attempt += 1;
      return (async function* () {
        if (attempt < 3) {
          return;
        }

        yield { choices: [{ delta: { content: "done" } }] };
      })();
    });

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {}, modelConfiguration: { reasoningEffort: "max" } } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(3);
    expect(
      (streamChatCompletion as jest.Mock).mock.calls.map((call) => call[1]?.reasoning_effort),
    ).toEqual(["max", "high", "low"]);

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string");

    expect(emittedText).toEqual(["done"]);
  });

  it("does not retry when visible text is buffered alongside reasoning output", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { reasoning_content: "thinking" } }] };
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {}, modelConfiguration: { reasoningEffort: "max" } } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(1);

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string");

    expect(emittedText).toEqual([
      "\n> **[思考プロセス (Thinking Process)]**\n> ",
      "thinking",
      "\n\n---\n\n",
      "done",
    ]);
  });

  it("nudges the model when it ends with an action announcement but no tool call", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    let attempt = 0;
    (streamChatCompletion as jest.Mock).mockImplementation(() => {
      attempt += 1;
      return (async function* () {
        if (attempt === 1) {
          yield { choices: [{ delta: { content: "テストを実行します。" } }] };
          yield { choices: [{ delta: {}, finish_reason: "stop" }] };
          return;
        }
        yield {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "run_tests", arguments: '{"suite":"all"}' },
                  },
                ],
              },
            },
          ],
        };
      })();
    });

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k3", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "run_tests",
            description: "Run tests",
            inputSchema: {
              type: "object",
              properties: { suite: { type: "string" } },
              required: ["suite"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(2);

    // The retry replays the announcement as an assistant message (with the
    // reasoning_content workaround for thinking models) and appends a nudge.
    const retryMessages = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1]?.messages;
    expect(retryMessages.at(-2)).toEqual({
      role: "assistant",
      content: "テストを実行します。",
      reasoning_content: " ",
    });
    expect(retryMessages.at(-1).role).toBe("user");
    expect(retryMessages.at(-1).content).toContain("no tool call was emitted");

    // The tool call announced in the first attempt is emitted on the retry.
    const toolCallPart = progress.report.mock.calls
      .map((call: any[]) => call[0])
      .find((part: any) => part?.name === "run_tests");
    expect(toolCallPart).toBeDefined();
    expect(toolCallPart.input).toEqual({ suite: "all" });

    // The announcement text itself is never shown to the user.
    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string");
    expect(emittedText.some((text) => text.includes("実行します"))).toBe(false);
  });

  it("does not nudge when the response is a normal final answer", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "修正が完了しました。" } }] };
      yield { choices: [{ delta: {}, finish_reason: "stop" }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "glm-5", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "run_tests", description: "Run tests", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(1);

    const emittedText = progress.report.mock.calls
      .map((call: any[]) => call[0]?.value)
      .filter((value: unknown): value is string => typeof value === "string");
    expect(emittedText).toEqual(["修正が完了しました。"]);
  });

  it("forces low reasoning effort on retry when Thinking Effort is left at default", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    let attempt = 0;
    (streamChatCompletion as jest.Mock).mockImplementation(() => {
      attempt += 1;
      return (async function* () {
        if (attempt === 1) {
          yield { choices: [{ delta: { reasoning_content: "thinking" } }] };
          return;
        }
        yield { choices: [{ delta: { content: "done" } }] };
      })();
    });

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-flash", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      { modelOptions: {} } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(2);
    expect(
      (streamChatCompletion as jest.Mock).mock.calls.map((call) => call[1]?.reasoning_effort),
    ).toEqual([undefined, "low"]);
  });

  describe("Anthropic streaming path (MiniMax)", () => {
    function anthropicSseResponse(events: object[]) {
      const payload = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
      return {
        ok: true,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(payload));
            controller.close();
          },
        }),
      };
    }

    function makeToken() {
      return {
        isCancellationRequested: false,
        onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
      };
    }

    function emittedTexts(progress: { report: jest.Mock }): string[] {
      return progress.report.mock.calls
        .map((call: any[]) => call[0]?.value)
        .filter((value: unknown): value is string => typeof value === "string");
    }

    const minimaxModel = {
      id: "minimax-m3",
      maxInputTokens: 100000,
      maxOutputTokens: 65536,
    } as any;

    const userMessage = [{ role: 1, content: [{ value: "Hi" }] }] as any;

    beforeEach(() => {
      // Prevent the constructor's dynamic model fetch from hitting the network.
      global.fetch = jest.fn().mockRejectedValue(new Error("no network in tests")) as any;
    });

    it("surfaces thinking deltas to the user like the OpenAI path does", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      (fetchWithRetry as jest.Mock).mockResolvedValue(
        anthropicSseResponse([
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "thinking" },
          },
          { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "done" } },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
        ]),
      );

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        minimaxModel,
        userMessage,
        { modelOptions: {} } as any,
        progress,
        makeToken() as any,
      );

      expect(fetchWithRetry).toHaveBeenCalledTimes(1);
      expect(emittedTexts(progress)).toEqual([
        "\n> **[思考プロセス (Thinking Process)]**\n> ",
        "thinking",
        "\n\n---\n\n",
        "done",
      ]);
    });

    it("retries reasoning-only responses even though thinking is now visible", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      let attempt = 0;
      (fetchWithRetry as jest.Mock).mockImplementation(() => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(
            anthropicSseResponse([
              {
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: "thinking" },
              },
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn", stop_sequence: null },
                usage: { output_tokens: 1 },
              },
            ]),
          );
        }
        return Promise.resolve(
          anthropicSseResponse([
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "thinking_delta", thinking: "thinking" },
            },
            { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "done" } },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn", stop_sequence: null },
              usage: { output_tokens: 1 },
            },
          ]),
        );
      });

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        minimaxModel,
        userMessage,
        { modelOptions: {} } as any,
        progress,
        makeToken() as any,
      );

      expect(fetchWithRetry).toHaveBeenCalledTimes(2);
      expect(emittedTexts(progress)).toEqual([
        "\n> **[思考プロセス (Thinking Process)]**\n> ",
        "thinking",
        "\n\n---\n\n",
        "\n> **[思考プロセス (Thinking Process)]**\n> ",
        "thinking",
        "\n\n---\n\n",
        "done",
      ]);
    });

    it("nudges the model when it ends with an action announcement but no tool call", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      let attempt = 0;
      (fetchWithRetry as jest.Mock).mockImplementation(() => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(
            anthropicSseResponse([
              {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "テストを実行します。" },
              },
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn", stop_sequence: null },
                usage: { output_tokens: 1 },
              },
            ]),
          );
        }
        return Promise.resolve(
          anthropicSseResponse([
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "tool_use", id: "tu_1", name: "run_tests" },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: '{"suite":"all"}' },
            },
            { type: "content_block_stop", index: 0 },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn", stop_sequence: null },
              usage: { output_tokens: 1 },
            },
          ]),
        );
      });

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        minimaxModel,
        userMessage,
        {
          modelOptions: {},
          tools: [
            {
              name: "run_tests",
              description: "Run tests",
              inputSchema: {
                type: "object",
                properties: { suite: { type: "string" } },
                required: ["suite"],
              },
            },
          ],
        } as any,
        progress,
        makeToken() as any,
      );

      expect(fetchWithRetry).toHaveBeenCalledTimes(2);

      const retryBody = JSON.parse((fetchWithRetry as jest.Mock).mock.calls.at(-1)?.[1]?.body);
      expect(retryBody.messages.at(-2)).toEqual({
        role: "assistant",
        content: "テストを実行します。",
      });
      expect(retryBody.messages.at(-1).role).toBe("user");
      expect(retryBody.messages.at(-1).content).toContain("no tool call was emitted");

      const toolCallPart = progress.report.mock.calls
        .map((call: any[]) => call[0])
        .find((part: any) => part?.name === "run_tests");
      expect(toolCallPart).toBeDefined();
      expect(toolCallPart.input).toEqual({ suite: "all" });
    });

    it("sends fixedTemperature=1 and top_p=0.95 for MiniMax M2 models", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      (fetchWithRetry as jest.Mock).mockResolvedValue(
        anthropicSseResponse([
          { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "done" } },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
        ]),
      );

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        { id: "minimax-m2.7", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
        userMessage,
        { modelOptions: {} } as any,
        progress,
        makeToken() as any,
      );

      const sentBody = JSON.parse((fetchWithRetry as jest.Mock).mock.calls.at(-1)?.[1]?.body);
      expect(sentBody.temperature).toBe(1);
      expect(sentBody.top_p).toBe(0.95);
    });

    it("does not send temperature/top_p for MiniMax M3 (no fixed values)", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      (fetchWithRetry as jest.Mock).mockResolvedValue(
        anthropicSseResponse([
          { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "done" } },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
        ]),
      );

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        minimaxModel,
        userMessage,
        { modelOptions: {} } as any,
        progress,
        makeToken() as any,
      );

      const sentBody = JSON.parse((fetchWithRetry as jest.Mock).mock.calls.at(-1)?.[1]?.body);
      expect(sentBody.temperature).toBeUndefined();
      expect(sentBody.top_p).toBeUndefined();
    });
  });

  describe("Responses streaming path (GPT 5.6 Luna)", () => {
    function responsesSseResponse(events: object[]) {
      const payload = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
      return {
        ok: true,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(payload));
            controller.close();
          },
        }),
      };
    }

    function makeToken() {
      return {
        isCancellationRequested: false,
        onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
      };
    }

    function emittedTexts(progress: { report: jest.Mock }): string[] {
      return progress.report.mock.calls
        .map((call: any[]) => call[0]?.value)
        .filter((value: unknown): value is string => typeof value === "string");
    }

    const lunaModel = {
      id: "gpt-5.6-luna",
      maxInputTokens: 272000,
      maxOutputTokens: 128000,
    } as any;

    const userMessage = [{ role: 1, content: [{ value: "Hi" }] }] as any;

    beforeEach(() => {
      // Prevent the constructor's dynamic model fetch from hitting the network.
      global.fetch = jest.fn().mockRejectedValue(new Error("no network in tests")) as any;
    });

    it("streams output text and reasoning summaries from /responses", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      (fetchWithRetry as jest.Mock).mockResolvedValue(
        responsesSseResponse([
          { type: "response.reasoning_summary_text.delta", delta: "thinking" },
          { type: "response.output_text.delta", delta: "done" },
          { type: "response.completed", response: { status: "completed" } },
        ]),
      );

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        lunaModel,
        userMessage,
        { modelOptions: {} } as any,
        progress,
        makeToken() as any,
      );

      expect(fetchWithRetry).toHaveBeenCalledTimes(1);
      const [url, init] = (fetchWithRetry as jest.Mock).mock.calls[0];
      expect(url).toContain("/responses");
      const body = JSON.parse(init.body);
      expect(body.model).toBe("gpt-5.6-luna");
      expect(body.stream).toBe(true);
      expect(body.store).toBe(false);
      expect(body.max_output_tokens).toBe(65536);
      expect(body.input).toEqual([{ type: "message", role: "user", content: "Hi" }]);
      expect(emittedTexts(progress)).toEqual([
        "\n> **[思考プロセス (Thinking Process)]**\n> ",
        "thinking",
        "\n\n---\n\n",
        "done",
      ]);
    });

    it("retries reasoning-only responses", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      let attempt = 0;
      (fetchWithRetry as jest.Mock).mockImplementation(() => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(
            responsesSseResponse([
              { type: "response.reasoning_summary_text.delta", delta: "thinking" },
              { type: "response.completed", response: { status: "completed" } },
            ]),
          );
        }
        return Promise.resolve(
          responsesSseResponse([
            { type: "response.reasoning_summary_text.delta", delta: "thinking" },
            { type: "response.output_text.delta", delta: "done" },
            { type: "response.completed", response: { status: "completed" } },
          ]),
        );
      });

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        lunaModel,
        userMessage,
        { modelOptions: {} } as any,
        progress,
        makeToken() as any,
      );

      expect(fetchWithRetry).toHaveBeenCalledTimes(2);
      const retryBody = JSON.parse((fetchWithRetry as jest.Mock).mock.calls.at(-1)?.[1]?.body);
      // Budget doubled from 65536 and capped at the model's 128K max output.
      expect(retryBody.max_output_tokens).toBe(128000);
      // Unconfigured effort forces "low" on retries so reasoning cannot
      // consume the whole budget again.
      expect(retryBody.reasoning).toEqual({ effort: "low", summary: "auto" });
      expect(emittedTexts(progress).filter((text) => text === "done")).toEqual(["done"]);
    });

    it("emits native function_call items as tool calls", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      (fetchWithRetry as jest.Mock).mockResolvedValue(
        responsesSseResponse([
          {
            type: "response.output_item.added",
            item: { type: "function_call", id: "fc_1", name: "run_tests", arguments: "" },
          },
          {
            type: "response.function_call_arguments.delta",
            item_id: "fc_1",
            delta: '{"suite":"',
          },
          { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: 'all"}' },
          {
            type: "response.output_item.done",
            item: {
              type: "function_call",
              id: "fc_1",
              name: "run_tests",
              arguments: '{"suite":"all"}',
            },
          },
          { type: "response.completed", response: { status: "completed" } },
        ]),
      );

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        lunaModel,
        userMessage,
        {
          modelOptions: {},
          tools: [
            {
              name: "run_tests",
              description: "Run tests",
              inputSchema: {
                type: "object",
                properties: { suite: { type: "string" } },
                required: ["suite"],
              },
            },
          ],
        } as any,
        progress,
        makeToken() as any,
      );

      const toolCallPart = progress.report.mock.calls
        .map((call: any[]) => call[0])
        .find((part: any) => part?.name === "run_tests");
      expect(toolCallPart).toBeDefined();
      expect(toolCallPart.input).toEqual({ suite: "all" });

      const sentBody = JSON.parse((fetchWithRetry as jest.Mock).mock.calls[0][1].body);
      expect(sentBody.tools).toEqual([
        {
          type: "function",
          name: "run_tests",
          description: expect.any(String),
          parameters: expect.objectContaining({ type: "object" }),
        },
      ]);
      expect(sentBody.tool_choice).toBe("auto");
    });

    it("retries truncated responses on max_output_tokens with a doubled budget", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      let attempt = 0;
      (fetchWithRetry as jest.Mock).mockImplementation(() => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(
            responsesSseResponse([
              { type: "response.output_text.delta", delta: "partial" },
              {
                type: "response.incomplete",
                response: {
                  status: "incomplete",
                  incomplete_details: { reason: "max_output_tokens" },
                },
              },
            ]),
          );
        }
        return Promise.resolve(
          responsesSseResponse([
            { type: "response.output_text.delta", delta: "partial complete" },
            { type: "response.completed", response: { status: "completed" } },
          ]),
        );
      });

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        lunaModel,
        userMessage,
        { modelOptions: {} } as any,
        progress,
        makeToken() as any,
      );

      expect(fetchWithRetry).toHaveBeenCalledTimes(2);
      const retryBody = JSON.parse((fetchWithRetry as jest.Mock).mock.calls.at(-1)?.[1]?.body);
      expect(retryBody.max_output_tokens).toBe(128000);
    });

    it("nudges the model when it ends with an action announcement but no tool call", async () => {
      (secrets.get as jest.Mock).mockResolvedValue("test-key");
      let attempt = 0;
      (fetchWithRetry as jest.Mock).mockImplementation(() => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(
            responsesSseResponse([
              { type: "response.output_text.delta", delta: "テストを実行します。" },
              { type: "response.completed", response: { status: "completed" } },
            ]),
          );
        }
        return Promise.resolve(
          responsesSseResponse([
            {
              type: "response.output_item.added",
              item: { type: "function_call", id: "fc_2", name: "run_tests", arguments: "" },
            },
            {
              type: "response.function_call_arguments.delta",
              item_id: "fc_2",
              delta: '{"suite":"all"}',
            },
            {
              type: "response.output_item.done",
              item: {
                type: "function_call",
                id: "fc_2",
                name: "run_tests",
                arguments: '{"suite":"all"}',
              },
            },
            { type: "response.completed", response: { status: "completed" } },
          ]),
        );
      });

      const progress = { report: jest.fn() };
      await provider.provideLanguageModelChatResponse(
        lunaModel,
        userMessage,
        {
          modelOptions: {},
          tools: [
            {
              name: "run_tests",
              description: "Run tests",
              inputSchema: {
                type: "object",
                properties: { suite: { type: "string" } },
                required: ["suite"],
              },
            },
          ],
        } as any,
        progress,
        makeToken() as any,
      );

      expect(fetchWithRetry).toHaveBeenCalledTimes(2);

      const retryBody = JSON.parse((fetchWithRetry as jest.Mock).mock.calls.at(-1)?.[1]?.body);
      expect(retryBody.input.at(-2)).toEqual({
        type: "message",
        role: "assistant",
        content: "テストを実行します。",
      });
      expect(retryBody.input.at(-1).type).toBe("message");
      expect(retryBody.input.at(-1).role).toBe("user");
      expect(retryBody.input.at(-1).content).toContain("no tool call was emitted");

      const toolCallPart = progress.report.mock.calls
        .map((call: any[]) => call[0])
        .find((part: any) => part?.name === "run_tests");
      expect(toolCallPart).toBeDefined();
      expect(toolCallPart.input).toEqual({ suite: "all" });
    });
  });

  it("retries incomplete tool calls even when no reasoning content is emitted", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    let attempt = 0;
    (streamChatCompletion as jest.Mock).mockImplementation(() => {
      attempt += 1;
      return (async function* () {
        if (attempt === 1) {
          yield {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      type: "function",
                      function: { name: "get_weather", arguments: '{"city": ' },
                    },
                  ],
                },
              },
            ],
          };
          return;
        }

        yield {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
                  },
                ],
              },
            },
          ],
        };
      })();
    });

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    expect(streamChatCompletion).toHaveBeenCalledTimes(2);

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0]).toEqual(
      expect.objectContaining({
        callId: "call_1",
        name: "get_weather",
        input: { city: "Tokyo" },
      }),
    );
  });

  it("assembles tool call arguments split across chunks", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"city": ' },
                },
              ],
            },
          },
        ],
      };
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '"Tokyo"}' },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Hi" }] }] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports.length).toBe(1);
    expect(toolCallReports[0][0].input).toEqual({ city: "Tokyo" });
  });

  it("does not emit tool calls with empty arguments when schema requires fields", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Read the file" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(0);
  });

  it("returns a text fallback when all tool calls are skipped as invalid", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");
    const captureSpy = jest.spyOn(outputChannel, "captureLog").mockImplementation(() => undefined);

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Read the file" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const textReports = progress.report.mock.calls.filter((c: any) => c[0]?.value);
    expect(textReports).toHaveLength(1);
    expect(textReports[0][0].value).toContain("filePath");
    expect(textReports[0][0].value).toContain("read_file");
    expect(captureSpy).not.toHaveBeenCalled();

    captureSpy.mockRestore();
  });

  it("returns a text fallback when invalid tool calls are preceded by whitespace content", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: " " } }] };
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:0",
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Read the file" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const textReports = progress.report.mock.calls.filter((c: any) => c[0]?.value);
    expect(textReports).toHaveLength(1);
    expect(textReports[0][0].value).toContain("filePath");
    expect(textReports[0][0].value).toContain("read_file");
  });

  it("emits a tool call parsed from text-embedded control tokens", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              content:
                '<|tool_call_begin|>read_file<|tool_call_argument_begin|>{"filePath":"/tmp/example.md"}<|tool_call_end|>',
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Read the file" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].name).toBe("read_file");
    expect(toolCallReports[0][0].input).toEqual({ filePath: "/tmp/example.md" });
  });

  it("preserves text order around a text-embedded tool call", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              content:
                'Before <|tool_call_begin|>read_file<|tool_call_argument_begin|>{"filePath":"/tmp/example.md"}<|tool_call_end|> after',
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Read the file" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    expect(progress.report.mock.calls).toHaveLength(3);
    expect(progress.report.mock.calls[0][0]).toEqual(expect.objectContaining({ value: "Before " }));
    expect(progress.report.mock.calls[1][0]).toEqual(
      expect.objectContaining({ name: "read_file" }),
    );
    expect(progress.report.mock.calls[2][0]).toEqual(expect.objectContaining({ value: " after" }));
  });

  it("emits a tool call when text-embedded control tokens are split across chunks", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              content:
                '<|tool_call_begin|>read_file<|tool_call_argument_begin|>{"filePath":"/tmp/exa',
            },
          },
        ],
      };
      yield {
        choices: [
          {
            delta: {
              content: 'mple.md"}<|tool_call_end|>',
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Read the file" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    const textReports = progress.report.mock.calls.filter((c: any) => c[0]?.value);

    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].name).toBe("read_file");
    expect(toolCallReports[0][0].input).toEqual({ filePath: "/tmp/example.md" });
    expect(textReports).toHaveLength(0);
  });

  it("repairs empty read_file arguments from editor context", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:0",
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 1,
          content: [
            {
              value:
                "<editorContext>\nThe user's current file is /tmp/example.md. The current selection is from line 158 to line 158.\n</editorContext>\n<userRequest>ツールを使ってファイルを読み込んでみてください</userRequest>",
            },
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].name).toBe("read_file");
    expect(toolCallReports[0][0].input).toEqual({
      filePath: "/tmp/example.md",
      startLine: 158,
      endLine: 158,
    });
  });

  it("repairs missing read_file line arguments from editor context", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:0",
                  type: "function",
                  function: { name: "read_file", arguments: '{"filePath":"/tmp/example.md"}' },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 1,
          content: [
            {
              value:
                "<editorContext>\nThe user's current file is /tmp/example.md. The current selection is from line 42 to line 45.\n</editorContext>\n<userRequest>Read the current selection</userRequest>",
            },
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].input).toEqual({
      filePath: "/tmp/example.md",
      startLine: 42,
      endLine: 45,
    });
  });

  it("does not inject selection lines when read_file line arguments are optional", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:0",
                  type: "function",
                  function: { name: "read_file", arguments: '{"filePath":"/tmp/example.md"}' },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 1,
          content: [
            {
              value:
                "<editorContext>\nThe user's current file is /tmp/example.md. The current selection is from line 42 to line 45.\n</editorContext>\n<userRequest>Read the whole file</userRequest>",
            },
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].input).toEqual({ filePath: "/tmp/example.md" });
  });

  it("repairs read_file with the current file path even when no selection lines are provided", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:0",
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 1,
          content: [
            {
              value:
                "<context>\nCwd: /tmp/workspace\n</context>\n<editorContext>\nThe user's current file is /tmp/example.md. \n</editorContext>\n<userRequest>Read the open file</userRequest>",
            },
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
              },
              required: ["filePath"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].input).toEqual({ filePath: "/tmp/example.md" });
  });

  it("defaults read_file line arguments when the schema requires a range but chat only provides the current file", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:0",
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 1,
          content: [
            {
              value:
                "<context>\nCwd: /tmp/workspace\n</context>\n<editorContext>\nThe user's current file is /tmp/example.md. \n</editorContext>\n<userRequest>Check the current file</userRequest>",
            },
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].input).toEqual({
      filePath: "/tmp/example.md",
      startLine: 1,
      endLine: 200,
    });
  });

  it("repairs list_dir with the current working directory from chat context", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "list_dir:0",
                  type: "function",
                  function: { name: "list_dir", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 1,
          content: [
            {
              value:
                "<context>\nCwd: /tmp/workspace\n</context>\n<userRequest>List files in the current directory</userRequest>",
            },
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "list_dir",
            description: "List files in a directory",
            inputSchema: {
              type: "object",
              properties: {
                path: { type: "string" },
              },
              required: ["path"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].name).toBe("list_dir");
    expect(toolCallReports[0][0].input).toEqual({ path: "/tmp/workspace" });
  });

  it("waits for later streamed arguments before validating a tool call", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "grep_search:0",
                  type: "function",
                  function: { name: "grep_search" },
                },
              ],
            },
          },
        ],
      };
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '{"query":"causal","isRegexp":false}' },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [{ role: 1, content: [{ value: "Test the memory tool" }] }] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "grep_search",
            description: "Search notes by text",
            inputSchema: {
              type: "object",
              properties: {
                query: {
                  type: "string",
                  description: "Search query",
                },
                isRegexp: {
                  type: "boolean",
                  description: "Whether query is a regular expression",
                },
              },
              required: ["query", "isRegexp"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].name).toBe("grep_search");
    expect(toolCallReports[0][0].input).toEqual({ query: "causal", isRegexp: false });
  });

  it("repairs text-embedded read_file arguments from editor context", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              content:
                "<|tool_call_begin|>read_file<|tool_call_argument_begin|>{}<|tool_call_end|>",
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 1,
          content: [
            {
              value:
                "<editorContext>\nThe user's current file is /tmp/example.md. The current selection is from line 10 to line 12.\n</editorContext>\n<userRequest>Read the selected lines</userRequest>",
            },
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0].name).toBe("read_file");
    expect(toolCallReports[0][0].input).toEqual({
      filePath: "/tmp/example.md",
      startLine: 10,
      endLine: 12,
    });
  });

  it("suppresses an immediate duplicate of the just-completed tool call", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:1",
                  type: "function",
                  function: {
                    name: "read_file",
                    arguments: '{"filePath":"/tmp/example.md","startLine":158,"endLine":158}',
                  },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 2,
          content: [
            new (vscode as any).LanguageModelToolCallPart("read_file:0", "read_file", {
              filePath: "/tmp/example.md",
              startLine: 158,
              endLine: 158,
            }),
          ],
        },
        {
          role: 1,
          content: [
            new (vscode as any).LanguageModelToolResultPart("read_file:0", [
              new (vscode as any).LanguageModelTextPart("**③ パネル・データ分析（差分の差分法）**"),
            ]),
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(0);
  });

  it("allows the same tool call again after an intervening user message", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "read_file:1",
                  type: "function",
                  function: {
                    name: "read_file",
                    arguments: '{"filePath":"/tmp/example.md","startLine":158,"endLine":158}',
                  },
                },
              ],
            },
          },
        ],
      };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 2,
          content: [
            new (vscode as any).LanguageModelToolCallPart("read_file:0", "read_file", {
              filePath: "/tmp/example.md",
              startLine: 158,
              endLine: 158,
            }),
          ],
        },
        {
          role: 1,
          content: [
            new (vscode as any).LanguageModelToolResultPart("read_file:0", [
              new (vscode as any).LanguageModelTextPart("**③ パネル・データ分析（差分の差分法）**"),
            ]),
          ],
        },
        {
          role: 1,
          content: [new (vscode as any).LanguageModelTextPart("Read that same line again.")],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const toolCallReports = progress.report.mock.calls.filter((c: any) => c[0]?.callId);
    expect(toolCallReports).toHaveLength(1);
    expect(toolCallReports[0][0]).toEqual(
      expect.objectContaining({ callId: "read_file:1", name: "read_file" }),
    );
  });

  it("sends non-empty reasoning_content for assistant tool call history", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 2,
          content: [
            new (vscode as any).LanguageModelTextPart("Let me check"),
            new (vscode as any).LanguageModelToolCallPart("call_1", "get_weather", {
              city: "Tokyo",
            }),
          ],
        },
        {
          role: 1,
          content: [
            new (vscode as any).LanguageModelToolResultPart("call_1", [
              new (vscode as any).LanguageModelTextPart("Sunny, 25C"),
            ]),
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [{ name: "get_weather", description: "Get weather", inputSchema: {} }],
      } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];
    expect(requestBody).toBeDefined();
    expect(requestBody.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          reasoning_content: " ",
          tool_calls: expect.any(Array),
        }),
      ]),
    );
  });

  it("sends reasoning_content for DeepSeek OpenAI assistant tool call history", async () => {
    (secrets.get as jest.Mock).mockResolvedValue("test-key");

    const mockStream = async function* () {
      yield { choices: [{ delta: { content: "done" } }] };
    };
    (streamChatCompletion as jest.Mock).mockReturnValue(mockStream());

    const progress = { report: jest.fn() };
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    };

    await provider.provideLanguageModelChatResponse(
      { id: "deepseek-v4-pro", maxInputTokens: 100000, maxOutputTokens: 65536 } as any,
      [
        {
          role: 2,
          content: [
            new (vscode as any).LanguageModelTextPart("Let me check"),
            new (vscode as any).LanguageModelToolCallPart("call_1", "read_file", {
              filePath: "/tmp/example.ts",
              startLine: 1,
              endLine: 2,
            }),
          ],
        },
        {
          role: 1,
          content: [
            new (vscode as any).LanguageModelToolResultPart("call_1", [
              new (vscode as any).LanguageModelTextPart("const x = 1;"),
            ]),
          ],
        },
      ] as any,
      {
        modelOptions: {},
        tools: [
          {
            name: "read_file",
            description: "Read a file from disk",
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                startLine: { type: "number" },
                endLine: { type: "number" },
              },
              required: ["filePath", "startLine", "endLine"],
            },
          },
        ],
      } as any,
      progress,
      token as any,
    );

    const requestBody = (streamChatCompletion as jest.Mock).mock.calls.at(-1)?.[1];

    expect(requestBody.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          reasoning_content: " ",
        }),
      ]),
    );
  });

  describe("OpenCode Go Models & Capability Inference", () => {
    it("bundles every OpenCode Go model in FALLBACK_MODELS", () => {
      const expectedModelIds = [
        "minimax-m3",
        "minimax-m3.1-flash",
        "minimax-m3.1-flash-free",
        "minimax-m4",
        "muse-ember-1.1",
        "muse-ember-1.1-free",
        "subq-savant-1.4-free",
        "subq-savant-1.4",
        "subq-savant-1.5",
        "minimax-m2.7",
        "minimax-m2.5",
        "claude-haiku-5-5",
        "kimi-k3",
        "kimi-k3.1-pro",
        "kimi-k3.1-pro-fast",
        "kimi-k3.2-flash",
        "kimi-k2.7-code",
        "kimi-k2.6",
        "kimi-k2.5",
        "glm-5.2",
        "glm-5.3",
        "glm-5.3-flash",
        "glm-5.3-fast",
        "glm-5.4",
        "glm-5.1",
        "glm-5",
        "deepseek-v4.1-flash",
        "deepseek-v4.1-flash-fast",
        "deepseek-v4-pro",
        "deepseek-v4-flash",
        "deepseek-v4-flash-vision-exp",
        "qwen4-max",
        "qwen3.7-max",
        "qwen3.8-max",
        "qwen3.8-flash",
        "qwen3.7-plus",
        "qwen3.6-plus",
        "qwen3.5-plus",
        "mimo-v2.6-flash",
        "mimo-v2.6-pro",
        "mimo-v2-pro",
        "mimo-v2-omni",
        "mimo-v2.5-pro",
        "mimo-v2.5",
        "hy4",
        "hy4-flash",
        "hy4-flash-free",
        "hy4-preview",
        "hy3",
        "hy3-preview",
        "gpt-6-luna",
        "gpt-5.6-luna",
        "grok-4.7",
        "grok-4.5",
        "muse-spark-1.3-contributor",
        "muse-spark-1.2-contributor",
        "ox-alpha-free",
        "longcat-2.5",
        "longcat-2.5-free",
        "longcat-2.5-preview-free",
        "longcat-2.0",
        "cat-jam-free",
        "space-bunny",
        "iceman-contributor-free",
        "hungerg-free",
        "beam-free",
        "beam-contributor",
        "step-5",
        "step-5-preview",
        "step-5-preview-free",
      ];

      expect(FALLBACK_MODELS).toHaveLength(expectedModelIds.length);
      for (const id of expectedModelIds) {
        const found = FALLBACK_MODELS.find((m) => m.id === id);
        expect(found).toBeDefined();
      }
      // A model added to the array without landing in `docs/models.md` (or vice versa) is
      // what let the catalog drift for weeks: `sync:pi` only ever compared ids it already
      // knew, so nothing failed. Tie the two files together here.
      const docs = fs.readFileSync(path.join(__dirname, "../docs/models.md"), "utf8");
      for (const model of FALLBACK_MODELS) {
        expect(docs).toContain(`| ${model.displayName} |`);
      }
    });

    it("correctly identifies reasoning_content workaround models", () => {
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("kimi-k3")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("kimi-k2.7-code")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("kimi-k2.6")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("kimi-k2.5")).toBe(false);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("deepseek-v4-pro")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("deepseek-v4-flash")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("deepseek-v4-flash-vision-exp")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("ox-alpha-free")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("deepseek-v5-preview")).toBe(true);
      expect(REASONING_CONTENT_WORKAROUND_MODELS.has("glm-5.3")).toBe(false);
    });

    it("correctly identifies thinking models requiring output token floor", () => {
      expect(THINKING_MODELS.has("gpt-5.6-luna")).toBe(true);
      expect(THINKING_MODELS.has("muse-spark-1.2-contributor")).toBe(true);
      expect(THINKING_MODELS.has("deepseek-v4-pro")).toBe(true);
      expect(THINKING_MODELS.has("kimi-k3")).toBe(true);
    });

    it("correctly infers capabilities for unknown/future models via inferModelInfo", () => {
      const futureKimi = inferModelInfo("kimi-k4-turbo");
      expect(futureKimi.supportsVision).toBe(true);
      expect(futureKimi.supportsThinking).toBe(true);
      expect(futureKimi.fixedTemperature).toBe(1);

      const futureQwen = inferModelInfo("qwen3.9-max");
      expect(futureQwen.supportsVision).toBe(true);
      expect(futureQwen.supportsThinking).toBe(true);
      expect(futureQwen.fixedTemperature).toBe(0.55);
      expect(futureQwen.fixedTopP).toBe(1);

      const futureMimo = inferModelInfo("mimo-v2.6-pro");
      expect(futureMimo.supportsVision).toBe(true);
      expect(futureMimo.contextWindow).toBe(1048576);

      const mimoV2Pro = inferModelInfo("mimo-v2-pro");
      expect(mimoV2Pro.supportsVision).toBe(false);

      const futureMinimax = inferModelInfo("minimax-m5");
      expect(futureMinimax.apiFormat).toBe("anthropic");
      expect(futureMinimax.maxOutput).toBe(131072);
    });
  });

  describe("provideTokenCount", () => {
    const dummyModel = { id: "kimi-k2.6", maxInputTokens: 100000, maxOutputTokens: 65536 } as any;
    const dummyToken = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn(() => ({ dispose: jest.fn() })),
    } as any;

    it("returns estimateTokens when input is a string", async () => {
      const count = await provider.provideTokenCount(dummyModel, "Hello world", dummyToken);
      expect(count).toBe(6);
    });

    it("returns accurate token count for message containing only tool results instead of legacy 2 tokens", async () => {
      const toolOutput = "Line 1\nLine 2\nLine 3: result data";
      const message = {
        role: 1,
        content: [
          new (vscode as any).LanguageModelToolResultPart("call_1", [
            new (vscode as any).LanguageModelTextPart(toolOutput),
          ]),
        ],
      };

      const count = await provider.provideTokenCount(dummyModel, message as any, dummyToken);
      // "Line 1\nLine 2\nLine 3: result data" has 32 chars -> ceil(32/2) = 16 tokens
      expect(count).toBeGreaterThan(10);
      expect(count).not.toBe(2);
    });
  });
});
