import { fetchWithRetry, streamChatCompletion } from "../src/api";
import { BASE_URL, REQUEST_TIMEOUT_MS, SESSION_ID } from "../src/constants";
import { OcGoStreamResponse } from "../src/types";

function holdRetryTimer(): Promise<void> {
  return new Promise((resolve) => {
    jest.spyOn(global, "setTimeout").mockImplementation(() => {
      resolve();
      return 0 as unknown as NodeJS.Timeout;
    });
  });
}

describe("fetchWithRetry", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns the response on success", async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
    } as any;
    global.fetch = jest.fn().mockResolvedValue({
      ...response,
    });

    const result = await fetchWithRetry(`${BASE_URL}/models`, {
      method: "GET",
      headers: { Authorization: "Bearer test-key" },
    });
    expect(result).toEqual(response);
    expect(fetch).toHaveBeenCalledWith(
      `${BASE_URL}/models`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
      }),
    );
  });

  it("returns the first non-retryable failure response", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
    } as any);

    const result = await fetchWithRetry(`${BASE_URL}/models`, { method: "GET" });
    expect(result.status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("aborts during a Retry-After wait without retrying", async () => {
    const controller = new AbortController();
    const timerScheduled = holdRetryTimer();
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: new Headers({ "Retry-After": "1" }),
    } as any);

    const request = fetchWithRetry(`${BASE_URL}/models`, {
      method: "GET",
      signal: controller.signal,
    });
    await timerScheduled;
    controller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("aborts during a network retry wait without retrying", async () => {
    const controller = new AbortController();
    const timerScheduled = holdRetryTimer();
    global.fetch = jest.fn().mockRejectedValue(new Error("Network error"));

    const request = fetchWithRetry(`${BASE_URL}/models`, {
      method: "GET",
      signal: controller.signal,
    });
    await timerScheduled;
    controller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("returns a 429 response immediately when Retry-After exceeds the retry limit", async () => {
    const response = {
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: new Headers({ "Retry-After": "120" }),
    } as any;
    global.fetch = jest.fn().mockResolvedValue(response);
    jest.spyOn(global, "setTimeout").mockImplementation(() => {
      throw new Error("A long Retry-After must not schedule a timer");
    });

    const result = await fetchWithRetry(`${BASE_URL}/models`, { method: "GET" });

    expect(result).toBe(response);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not call fetch when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    global.fetch = jest.fn();

    await expect(
      fetchWithRetry(`${BASE_URL}/models`, { method: "GET", signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("streamChatCompletion", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("yields parsed SSE chunks", async () => {
    const chunk: OcGoStreamResponse = {
      id: "1",
      object: "chat.completion.chunk",
      created: 1,
      model: "kimi-k2.6",
      choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }],
    };
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      body: stream,
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    const results: OcGoStreamResponse[] = [];
    for await (const item of gen) {
      results.push(item);
    }

    expect(results).toHaveLength(1);
    expect(results[0].choices[0].delta.content).toBe("Hello");
    expect(fetch).toHaveBeenCalledWith(
      `${BASE_URL}/chat/completions`,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer key",
          "x-opencode-session": SESSION_ID,
        }),
      }),
    );
  });

  it("throws on non-ok response", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      text: async () => "Server error",
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    await expect(gen.next()).rejects.toThrow("OpenCode Go server error (500)");
  });

  it("throws authentication error on 401", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      text: async () => "Invalid key",
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    await expect(gen.next()).rejects.toThrow("OpenCode Go API authentication failed (401)");
  });

  it("returns the last response when retries are exhausted on a retryable status", async () => {
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = ((callback: () => void) => {
      callback();
      return 0 as any;
    }) as any;
    const response = {
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
      headers: new Headers(),
    } as any;
    global.fetch = jest.fn().mockResolvedValue(response);

    try {
      const result = await fetchWithRetry(`${BASE_URL}/models`, { method: "GET" });

      expect(result).toBe(response);
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      global.setTimeout = originalSetTimeout;
    }
  });

  it("retries on 429 and eventually throws the detailed rate-limit error after exhausting retries", async () => {
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = ((callback: () => void, delay?: number) => {
      if (delay === REQUEST_TIMEOUT_MS) {
        return originalSetTimeout(callback, delay);
      }
      callback();
      return 0 as any;
    }) as any;

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: { get: (name: string) => (name === "retry-after" ? "0" : null) },
      text: async () => "Rate limited",
    } as any);

    try {
      const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
      await expect(gen.next()).rejects.toThrow("OpenCode Go rate limit reached (429)");
      expect(fetch).toHaveBeenCalledTimes(5);
    } finally {
      global.setTimeout = originalSetTimeout;
    }
  });

  it("retries on network failure and succeeds", async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
    } as any;
    global.fetch = jest
      .fn()
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(response);

    const result = await fetchWithRetry(`${BASE_URL}/models`, { method: "GET" });
    expect(result).toEqual(response);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retries up to 3 times then throws", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("Network error"));

    await expect(fetchWithRetry(`${BASE_URL}/models`, { method: "GET" })).rejects.toThrow(
      "Network error",
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("retries on 429 with Retry-After then succeeds", async () => {
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = ((callback: () => void) => callback()) as any;
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
    } as any;
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: (name: string) => (name === "retry-after" ? "1" : null) },
      } as any)
      .mockResolvedValueOnce(response);

    try {
      const result = await fetchWithRetry(`${BASE_URL}/models`, { method: "GET" });
      expect(result).toEqual(response);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      global.setTimeout = originalSetTimeout;
    }
  });

  it("retries on 503 then succeeds", async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
    } as any;
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        headers: { get: () => null },
      } as any)
      .mockResolvedValueOnce(response);

    const result = await fetchWithRetry(`${BASE_URL}/models`, { method: "GET" });
    expect(result).toEqual(response);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not retry on 401", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
    } as any);

    const result = await fetchWithRetry(`${BASE_URL}/models`, { method: "GET" });
    expect(result.status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("handles partial lines across chunks", async () => {
    const chunk: OcGoStreamResponse = {
      id: "1",
      object: "chat.completion.chunk",
      created: 1,
      model: "kimi-k2.6",
      choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }],
    };
    const encoder = new TextEncoder();
    const jsonStr = JSON.stringify(chunk);
    const part1 = `data: ${jsonStr.slice(0, 10)}`;
    const part2 = `${jsonStr.slice(10)}\n\n`;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(part1));
        controller.enqueue(encoder.encode(part2));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      body: stream,
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    const results: OcGoStreamResponse[] = [];
    for await (const item of gen) {
      results.push(item);
    }

    expect(results).toHaveLength(1);
    expect(results[0].choices[0].delta.content).toBe("Hello");
  });

  it("skips malformed JSON lines", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: {invalid json}\n\n"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      body: stream,
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    const results: OcGoStreamResponse[] = [];
    for await (const item of gen) {
      results.push(item);
    }

    expect(results).toHaveLength(0);
  });

  it("detects token limit errors in 400 responses", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      text: async () =>
        JSON.stringify({
          error: {
            message: "Token limit exceeded. Max tokens: 65536",
            type: "token_limit_exceeded",
          },
        }),
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    await expect(gen.next()).rejects.toThrow("token limit exceeded");
  });

  it("parses structured JSON error bodies for detail", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      text: async () => JSON.stringify({ error: { message: "Model not found: unknown-model" } }),
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    await expect(gen.next()).rejects.toThrow("Model not found");
  });

  it("includes 401 guidance with manage command", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      text: async () => "Unauthorized",
    } as any);

    const gen = streamChatCompletion("key", { model: "kimi-k2.6", messages: [], stream: true });
    await expect(gen.next()).rejects.toThrow("Manage OpenCode Go API Key");
  });
});
