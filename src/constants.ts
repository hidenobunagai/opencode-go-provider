import { randomUUID } from "node:crypto";
import { version } from "../package.json";

export const BASE_URL = "https://opencode.ai/zen/go/v1";
export const EXTENSION_VERSION: string = version;

/**
 * Stable session ID sent as `x-opencode-session` on every OpenCode Go
 * request. VS Code's language model provider API exposes no conversation
 * identifier, so this ID is generated once per extension activation
 * (roughly one VS Code window session) — the closest stable "session"
 * available to a third-party provider.
 */
export const SESSION_ID: string = randomUUID();

/** Compute a dynamic safety margin: 1% of context window, minimum 2048 tokens.
 * Larger models need proportionally larger margins for system overhead. */
export function getContextWindowSafetyMargin(contextWindow: number): number {
  return Math.max(2048, Math.floor(contextWindow * 0.01));
}

/** Default token limit if model info is unknown */
export const DEFAULT_MAX_OUTPUT_TOKENS = 65536;

/** Maximum retry delay in milliseconds */
export const MAX_RETRY_DELAY_MS = 30000;

/** Base retry delay in milliseconds */
export const BASE_RETRY_DELAY_MS = 1000;

/** Request timeout in milliseconds */
export const REQUEST_TIMEOUT_MS = 120000;

/**
 * Timeout for the dynamic model-list fetch (milliseconds).
 * The fetch is informational only — bundled FALLBACK_MODELS are used when
 * it fails — so it must never hang activation or a model-info refresh
 * indefinitely the way a bare fetch() without a signal can.
 */
export const MODELS_FETCH_TIMEOUT_MS = 10000;

/**
 * How long a successful usage (quota) fetch is reused (milliseconds).
 * Usage is refreshed on activation, after every chat response, on API-key
 * changes and on demand, so without a short cache a burst of those
 * triggers issues a burst of identical /usage requests. 30 s keeps the
 * status bar effectively current while collapsing such bursts; failed
 * fetches are never cached.
 */
export const USAGE_CACHE_TTL_MS = 30000;

/**
 * Per-read timeout for SSE stream reads (milliseconds).
 * Prevents infinite hangs when the server pauses mid-stream or the
 * connection silently drops.  The reader races against this timeout;
 * if it fires, the stream is cancelled and the generator exits so
 * the retry loop can re-establish a new connection.
 */
export const STREAM_READ_TIMEOUT_MS = 60000;

/** Max tool result characters for Anthropic API */
export const ANTHROPIC_MAX_TOOL_RESULT_CHARS = 20000;

/** Explicit model IDs that require the reasoning_content workaround. */
const REASONING_CONTENT_WORKAROUND_STATIC_SET = new Set([
  "kimi-k2.6",
  "kimi-k2.7-code",
  "kimi-k3",
  "deepseek-v4-pro",
  "deepseek-v4-flash",
  "ox-alpha-free",
]);

/**
 * Models that internally reason even though they do not need the
 * reasoning_content workaround (e.g. Responses API models).  They still
 * consume part of the output budget on reasoning, so they get the same
 * minimum output budget floor as workaround models.
 */
const THINKING_MODEL_STATIC_SET = new Set(["gpt-5.6-luna", "muse-spark-1.2-contributor"]);

/** Models that require the reasoning_content workaround */
export const REASONING_CONTENT_WORKAROUND_MODELS = {
  has(modelId: string): boolean {
    if (REASONING_CONTENT_WORKAROUND_STATIC_SET.has(modelId)) {
      return true;
    }
    if (modelId.startsWith("kimi-")) {
      return !modelId.includes("k2.5");
    }
    if (modelId.startsWith("deepseek-")) {
      const match = modelId.match(/deepseek-v(\d+)/);
      if (match) {
        const version = parseInt(match[1], 10);
        return version >= 4;
      }
      return modelId.includes("-r1") || modelId.includes("-r2");
    }
    return false;
  },
};

/** Models with internal reasoning that need a minimum output budget */
export const THINKING_MODELS = {
  has(modelId: string): boolean {
    return (
      THINKING_MODEL_STATIC_SET.has(modelId) || REASONING_CONTENT_WORKAROUND_MODELS.has(modelId)
    );
  },
};
