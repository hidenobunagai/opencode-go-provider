import { SESSION_ID, USAGE_CACHE_TTL_MS } from "./constants";
import { debugLog } from "./output-channel";

/** OpenCode Go quota endpoint: rolling (5h), weekly, monthly usage percentages. */
const USAGE_ENDPOINT = "https://opencode.ai/zen/go/v1/usage";

/** Quota fetch is informational only and must never block the chat. */
const USAGE_FETCH_TIMEOUT_MS = 6000;

export interface UsageWindowInfo {
  status?: string;
  percent?: number;
  resetsAt?: string;
}

export interface OpenCodeGoUsage {
  usage?: {
    rolling?: UsageWindowInfo;
    weekly?: UsageWindowInfo;
    monthly?: UsageWindowInfo;
  };
}

/** Human-duration until a quota window resets ("4h55m", "2d2h", "12m"). */
export function fmtResetsAt(iso?: string): string {
  if (!iso) {
    return "-";
  }
  try {
    const diff = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(diff)) {
      return iso;
    }
    if (diff <= 0) {
      return "soon";
    }
    const totalHours = Math.floor(diff / 3_600_000);
    const minutes = Math.floor((diff % 3_600_000) / 60_000);
    if (totalHours > 24) {
      return `${Math.floor(totalHours / 24)}d${totalHours % 24}h`;
    }
    if (totalHours > 0) {
      return `${totalHours}h${minutes}m`;
    }
    return `${minutes}m`;
  } catch {
    return iso;
  }
}

/** Full Pi-style line: "Go usage — 5h 1% (in 4h55m) · 週 16% (in 5d0h) · 月 76% (in 2d2h)". */
export function buildUsageLine(usage: OpenCodeGoUsage): string | null {
  const { rolling, weekly, monthly } = usage.usage ?? {};
  if (!rolling && !weekly && !monthly) {
    return null;
  }
  const parts: string[] = [];
  if (rolling) {
    parts.push(`5h ${rolling.percent ?? "?"}% (in ${fmtResetsAt(rolling.resetsAt)})`);
  }
  if (weekly) {
    parts.push(`週 ${weekly.percent ?? "?"}% (in ${fmtResetsAt(weekly.resetsAt)})`);
  }
  if (monthly) {
    parts.push(`月 ${monthly.percent ?? "?"}% (in ${fmtResetsAt(monthly.resetsAt)})`);
  }
  return `Go usage — ${parts.join(" · ")}`;
}

/** Compact status-bar text without reset times: "Go 5h 1% · 週 16% · 月 76%". */
export function buildStatusBarText(usage: OpenCodeGoUsage): string | null {
  const { rolling, weekly, monthly } = usage.usage ?? {};
  if (!rolling && !weekly && !monthly) {
    return null;
  }
  const parts: string[] = [];
  if (rolling) {
    parts.push(`5h ${rolling.percent ?? "?"}%`);
  }
  if (weekly) {
    parts.push(`週 ${weekly.percent ?? "?"}%`);
  }
  if (monthly) {
    parts.push(`月 ${monthly.percent ?? "?"}%`);
  }
  return `Go ${parts.join(" · ")}`;
}

export function monthlyPercent(usage: OpenCodeGoUsage): number | undefined {
  return usage.usage?.monthly?.percent;
}

export interface UsageFetchResult {
  line: string | null;
  usage: OpenCodeGoUsage | null;
  error?: string;
}

interface UsageCacheEntry {
  result: UsageFetchResult;
  fetchedAt: number;
}

let usageInFlight: { key: string; promise: Promise<UsageFetchResult> } | null = null;
let usageCache: { key: string; entry: UsageCacheEntry } | null = null;

function usageCacheKey(apiKey: string, userAgent?: string): string {
  return `${apiKey}\n${userAgent ?? ""}`;
}

/** Drop the cached / in-flight usage state (used by tests). */
export function resetUsageFetchCache(): void {
  usageInFlight = null;
  usageCache = null;
}

export async function fetchOpenCodeGoUsage(
  apiKey?: string,
  userAgent?: string,
): Promise<UsageFetchResult> {
  if (!apiKey) {
    return { line: null, usage: null };
  }
  const key = usageCacheKey(apiKey, userAgent);
  // Reuse a recent successful fetch: refresh triggers (activation, every
  // chat completion, API-key change, the showUsage command) often fire in
  // bursts and quota figures do not change second-by-second.
  if (
    usageCache &&
    usageCache.key === key &&
    Date.now() - usageCache.entry.fetchedAt < USAGE_CACHE_TTL_MS
  ) {
    return usageCache.entry.result;
  }
  // De-duplicate concurrent fetches for the same key, mirroring the
  // model-list fetch in provider.ts.
  if (usageInFlight && usageInFlight.key === key) {
    return usageInFlight.promise;
  }
  const promise = fetchOpenCodeGoUsageOnce(apiKey, userAgent)
    .then((result) => {
      // Only successful results are cached; an error must be retried by
      // the next refresh instead of being served for the whole TTL.
      if (result.usage) {
        usageCache = { key, entry: { result, fetchedAt: Date.now() } };
      }
      return result;
    })
    .finally(() => {
      if (usageInFlight && usageInFlight.promise === promise) {
        usageInFlight = null;
      }
    });
  usageInFlight = { key, promise };
  return promise;
}

async function fetchOpenCodeGoUsageOnce(
  apiKey: string,
  userAgent?: string,
): Promise<UsageFetchResult> {
  try {
    const response = await fetch(USAGE_ENDPOINT, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "x-opencode-session": SESSION_ID,
        ...(userAgent ? { "User-Agent": userAgent } : {}),
      },
      signal: AbortSignal.timeout(USAGE_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const error = `HTTP ${response.status} ${body.slice(0, 120)}`;
      debugLog("fetchUsage", error);
      return { line: null, usage: null, error };
    }
    const usage = (await response.json()) as OpenCodeGoUsage;
    const line = buildUsageLine(usage);
    debugLog("fetchUsage", line ?? "no usage data");
    return { line, usage };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    debugLog("fetchUsageError", message);
    return { line: null, usage: null, error: message };
  }
}
