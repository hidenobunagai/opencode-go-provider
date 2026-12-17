import {
  BASE_RETRY_DELAY_MS,
  BASE_URL,
  MAX_RETRY_DELAY_MS,
  REQUEST_TIMEOUT_MS,
  SESSION_ID,
} from "./constants";
import { debugLog } from "./output-channel";
import { readSseLines } from "./streaming/sse";
import { OcGoChatCompletionResponse, OcGoChatRequest, OcGoStreamResponse } from "./types";

/**
 * Determine whether an HTTP status code is safe to retry.
 * Retries on 429 (rate limit), 502, 503, 504 (server errors).
 * Never retries on 400, 401, 403, 404, 422 (client errors).
 */
function isRetryableHttpError(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/**
 * Read Retry-After header value in milliseconds.
 * Supports both seconds (integer) and HTTP-date formats.
 */
function getRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (!raw) return undefined;

  const seconds = Number.parseInt(raw, 10);
  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds * 1000;
  }

  const httpDate = Date.parse(raw);
  if (Number.isFinite(httpDate)) {
    const delay = httpDate - Date.now();
    return delay > 0 ? delay : undefined;
  }

  return undefined;
}

function getAbortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) {
    return signal.reason;
  }

  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  if (signal.aborted) {
    return Promise.reject(getAbortReason(signal));
  }

  return new Promise((resolve, reject) => {
    let timerCompleted = false;
    const onAbort = () => {
      clearTimeout(timeoutId);
      signal.removeEventListener("abort", onAbort);
      reject(getAbortReason(signal));
    };

    const timeoutId = setTimeout(() => {
      timerCompleted = true;
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    if (!timerCompleted) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * Calculate delay with exponential backoff and full jitter.
 * This prevents thundering herd when multiple clients retry simultaneously.
 */
function calculateRetryDelay(attempt: number, retryAfter?: number): number {
  if (retryAfter !== undefined && retryAfter > 0) {
    // Add jitter to server-provided retry-after (±25%)
    // Longer server delays are returned to the caller without retrying.
    const jitter = retryAfter * 0.25 * (Math.random() * 2 - 1);
    return Math.max(Math.round(retryAfter + jitter), 0);
  }

  const exponentialDelay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
  const cappedDelay = Math.min(exponentialDelay, MAX_RETRY_DELAY_MS);
  // Full jitter: random delay between 0 and cappedDelay
  return Math.round(Math.random() * cappedDelay);
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  retries = 3,
): Promise<Response> {
  let lastError: Error | undefined;
  let lastResponse: Response | undefined;
  const signal = init.signal ?? undefined;
  for (let i = 0; i < retries; i++) {
    if (signal?.aborted) {
      throw getAbortReason(signal);
    }

    try {
      const response = await fetch(url, init);
      if (response.ok || !isRetryableHttpError(response.status)) {
        return response;
      }

      const retryAfter = getRetryAfterMs(response);
      if (retryAfter !== undefined && retryAfter > MAX_RETRY_DELAY_MS) {
        return response;
      }

      // Keep the response itself, not a synthetic error: on exhaustion the
      // caller (throwApiError) needs its body and headers to explain the
      // failure (server detail, Retry-After, status-specific guidance).
      lastResponse = response;
      lastError = undefined;
      if (i < retries - 1) {
        const delay = calculateRetryDelay(i, retryAfter);
        debugLog(
          "fetchWithRetry",
          `Attempt ${i + 1} failed with ${response.status}, retrying after ${delay}ms`,
        );
        // Release the discarded response body so the connection can be reused.
        try {
          await response.body?.cancel();
        } catch {
          // Best effort only; a failed cancel must not mask the retry.
        }
        await waitForRetry(delay, signal);
      }
    } catch (error) {
      lastResponse = undefined;
      lastError = error instanceof Error ? error : new Error(String(error));
      if (lastError.name === "AbortError") {
        throw lastError;
      }
      if (signal?.aborted) {
        throw getAbortReason(signal);
      }
      if (i < retries - 1) {
        const delay = calculateRetryDelay(i);
        debugLog(
          "fetchWithRetry",
          `Attempt ${i + 1} failed with network error, retrying after ${delay}ms`,
        );
        await waitForRetry(delay, signal);
      }
    }
  }
  if (lastResponse) {
    return lastResponse;
  }
  throw lastError ?? new Error("Network request failed after retries");
}

function buildChatCompletionHeaders(apiKey: string, userAgent?: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "x-opencode-session": SESSION_ID,
    ...(userAgent ? { "User-Agent": userAgent } : {}),
  };
}

async function createChatCompletionResponse(
  apiKey: string,
  requestBody: OcGoChatRequest,
  signal?: AbortSignal,
  userAgent?: string,
): Promise<Response> {
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), REQUEST_TIMEOUT_MS);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  const response = await fetchWithRetry(
    `${BASE_URL}/chat/completions`,
    {
      method: "POST",
      headers: buildChatCompletionHeaders(apiKey, userAgent),
      body: JSON.stringify(requestBody),
      signal: combinedSignal,
    },
    5,
  ).finally(() => clearTimeout(timeoutId));

  return response;
}

/** Parse a non-OK response body into a detail string (JSON error message or raw text). */
function extractErrorDetail(response: Response, rawBody: string): string {
  try {
    const body = JSON.parse(rawBody) as { error?: { message?: string } };
    if (body.error?.message) {
      return body.error.message;
    }
  } catch {
    // Non-JSON body — fall through to raw text
  }
  return rawBody.trim().slice(0, 500);
}

/** Throw a user-facing error for a failed request, with status-specific guidance. */
export async function throwApiError(response: Response, label: string): Promise<never> {
  const rawBody = await response.text();
  const detail = extractErrorDetail(response, rawBody);

  if (response.status === 401 || response.status === 403) {
    const guide =
      'Run "OpenCode Go: Manage OpenCode Go API Key" from the Command Palette to update your API key.';
    throw new Error(
      `OpenCode Go API authentication failed (${response.status}). Your API key may be invalid or expired.\n${guide}\n${detail}`,
    );
  }

  if (response.status === 429) {
    const retryAfter = response.headers.get("retry-after");
    const retryInfo = retryAfter ? `Retry after ${retryAfter}. ` : "";
    throw new Error(`OpenCode Go rate limit reached (429). ${retryInfo}${detail}`);
  }

  if (response.status === 400) {
    if (
      detail.toLowerCase().includes("token") &&
      (detail.toLowerCase().includes("limit") || detail.toLowerCase().includes("exceed"))
    ) {
      throw new Error(
        `OpenCode Go token limit exceeded. Try reducing conversation history, splitting the request, or switching to a model with a larger context window.\n${detail}`,
      );
    }
    throw new Error(
      `OpenCode Go API error (400): The request was invalid.\n${detail || rawBody.trim().slice(0, 500)}`,
    );
  }

  if (response.status >= 500 && response.status < 600) {
    throw new Error(
      `OpenCode Go server error (${response.status}). The service may be experiencing issues.\n${detail}`,
    );
  }

  throw new Error(
    `${label} (${response.status} ${response.statusText})\n${detail || rawBody.trim().slice(0, 500)}`,
  );
}

export async function requestChatCompletion(
  apiKey: string,
  requestBody: OcGoChatRequest,
  signal?: AbortSignal,
  userAgent?: string,
): Promise<OcGoChatCompletionResponse> {
  const response = await createChatCompletionResponse(apiKey, requestBody, signal, userAgent);
  if (!response.ok) {
    await throwApiError(response, "OpenCode Go API error");
  }
  return (await response.json()) as OcGoChatCompletionResponse;
}

export async function* streamChatCompletion(
  apiKey: string,
  requestBody: OcGoChatRequest,
  signal?: AbortSignal,
  userAgent?: string,
): AsyncGenerator<OcGoStreamResponse, void, unknown> {
  const response = await createChatCompletionResponse(apiKey, requestBody, signal, userAgent);

  if (!response.ok) {
    await throwApiError(response, "OpenCode Go API error");
  }

  if (!response.body) {
    throw new Error("No response body from OpenCode Go API");
  }

  let malformedSseCount = 0;
  const MALFORMED_SSE_WARN_THRESHOLD = 10;

  for await (const line of readSseLines(response.body)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data: ")) continue;
    const data = trimmed.slice(6);
    if (data === "[DONE]") continue;
    try {
      const parsed = JSON.parse(data) as OcGoStreamResponse;
      yield parsed;
    } catch {
      malformedSseCount++;
      debugLog("streamChatCompletion", `Malformed SSE line: ${data.slice(0, 200)}`);
    }
  }

  if (malformedSseCount >= MALFORMED_SSE_WARN_THRESHOLD) {
    debugLog(
      "streamChatCompletion",
      `Received ${malformedSseCount} malformed SSE lines (threshold: ${MALFORMED_SSE_WARN_THRESHOLD})`,
    );
  }
}
