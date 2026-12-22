// tool-repair.ts — context extraction, argument repair, tool call dedup
import * as vscode from "vscode";
import { hasTextValue, isToolCallPart, isToolResultPart } from "./message-parts";

interface ToolSchema {
  required?: string[];
  enumValues?: Record<string, string[]>;
  propertyTypes?: Record<string, string>;
}

interface ToolInputSchema {
  required?: unknown;
  properties?: unknown;
}

interface ChatRequestContext {
  filePath?: string;
  startLine?: number;
  endLine?: number;
  cwd?: string;
}

/**
 * Stable stringify for tool-call arguments: object keys are sorted
 * recursively so key order never changes the result, while nested
 * objects and arrays keep all of their content.
 *
 * The previous implementation passed the sorted top-level keys as the
 * replacer array of JSON.stringify. A replacer array is a whitelist
 * applied at every depth, so any nested key that was not also a
 * top-level key was silently dropped: { options: { query: "a" } } and
 * { options: { query: "b" } } both canonicalised to {"options":{}},
 * and the de-duplication in getCompletedToolCallKeys could suppress a
 * genuinely different tool call as if it had already completed.
 */
export function stableStringifyToolArgs(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringifyToolArgs(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringifyToolArgs(record[key])}`);
  return `{${entries.join(",")}}`;
}

export function buildToolCallCanonicalKey(name: string, args: unknown): string {
  return `${name.toLowerCase()}:${stableStringifyToolArgs(args)}`;
}

export function getCompletedToolCallKeys(
  messages: readonly vscode.LanguageModelChatMessage[],
  requestContext: ChatRequestContext | undefined,
  toolSchemas: ReadonlyMap<string, ToolSchema>,
): Set<string> {
  let startIndex = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== vscode.LanguageModelChatMessageRole.User) continue;
    const hasNonToolResultContent = message.content.some((part) => !isToolResultPart(part));
    if (hasNonToolResultContent) {
      startIndex = i + 1;
      break;
    }
  }

  const completedCallIds = new Set<string>();
  for (const message of messages.slice(startIndex)) {
    for (const part of message.content) {
      if (isToolResultPart(part)) {
        completedCallIds.add(part.callId);
      }
    }
  }

  const keys = new Set<string>();
  for (const message of messages.slice(startIndex)) {
    for (const part of message.content) {
      if (!isToolCallPart(part) || !completedCallIds.has(part.callId)) {
        continue;
      }
      const repairedArgs = repairToolArguments(
        part.name,
        part.input ?? {},
        requestContext,
        toolSchemas.get(part.name.toLowerCase()),
      );
      keys.add(buildToolCallCanonicalKey(part.name, repairedArgs));
    }
  }
  return keys;
}

export function getToolSchemaMap(
  options: vscode.ProvideLanguageModelChatResponseOptions,
): Map<string, ToolSchema> {
  const map = new Map<string, ToolSchema>();
  for (const tool of options.tools ?? []) {
    const inputSchema = tool.inputSchema as ToolInputSchema | undefined;
    const required = Array.isArray(inputSchema?.required)
      ? inputSchema.required.filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        )
      : undefined;
    const enumValues: Record<string, string[]> = {};
    const propertyTypes: Record<string, string> = {};
    const properties =
      typeof inputSchema?.properties === "object" && inputSchema.properties !== null
        ? (inputSchema.properties as Record<string, unknown>)
        : {};
    for (const [name, value] of Object.entries(properties)) {
      const propSchema =
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? (value as { enum?: unknown; type?: unknown })
          : undefined;
      if (Array.isArray(propSchema?.enum)) {
        const allowed = propSchema.enum.filter((item): item is string => typeof item === "string");
        if (allowed.length > 0) {
          enumValues[name] = allowed;
        }
      }
      if (typeof propSchema?.type === "string") {
        propertyTypes[name] = propSchema.type;
      }
    }
    const key = tool.name.toLowerCase();
    map.set(key, { required, enumValues, propertyTypes });
  }
  return map;
}

export function hasRequiredToolArguments(args: unknown, schema: ToolSchema | undefined): boolean {
  return getMissingRequiredToolArguments(args, schema).length === 0;
}

export function getMissingRequiredToolArguments(
  args: unknown,
  schema: ToolSchema | undefined,
): string[] {
  const required = schema?.required ?? [];
  if (required.length === 0) return [];
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [...required];
  const record = args as Record<string, unknown>;
  return required.filter(
    (key) =>
      !(key in record && record[key] !== undefined && record[key] !== null && record[key] !== ""),
  );
}

export function buildInvalidToolCallFallback(
  skippedToolCalls: readonly { name: string; required: string[]; missing: string[] }[],
): string | undefined {
  const skippedWithRequiredArgs = skippedToolCalls.find(
    (tc) => tc.missing.length > 0 || tc.required.length > 0,
  );
  if (!skippedWithRequiredArgs) return undefined;
  const missingArgs = (
    skippedWithRequiredArgs.missing.length > 0
      ? skippedWithRequiredArgs.missing
      : skippedWithRequiredArgs.required
  )
    .map((a) => `\`${a}\``)
    .join(", ");
  return `The model tried to call \`${skippedWithRequiredArgs.name}\` without the required argument(s) ${missingArgs}. Please retry the request and provide those arguments explicitly.`;
}

export function extractChatRequestContext(
  messages: readonly vscode.LanguageModelChatMessage[],
): ChatRequestContext | undefined {
  const filePattern = /The user's current file is\s+([^\n]+?)\.(?:\s|$)/;
  const selectionPattern = /The current selection is from line\s+(\d+)\s+to line\s+(\d+)/;
  const cwdPattern = /(?:^|\n)Cwd:\s+([^\n]+)/;
  const context: ChatRequestContext = {};

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    for (const part of message.content) {
      const text =
        part instanceof vscode.LanguageModelTextPart
          ? part.value
          : hasTextValue(part)
            ? part.value
            : undefined;
      if (!text) continue;

      const fileMatch = text.match(filePattern);
      const selectionMatch = text.match(selectionPattern);
      const cwdMatch = text.match(cwdPattern);

      if (fileMatch && !context.filePath) context.filePath = fileMatch[1].trim();
      if (cwdMatch && !context.cwd) context.cwd = cwdMatch[1].trim();
      if (selectionMatch && context.startLine === undefined && context.endLine === undefined) {
        const startLine = Number(selectionMatch[1]);
        const endLine = Number(selectionMatch[2]);
        if (Number.isFinite(startLine) && Number.isFinite(endLine)) {
          context.startLine = startLine;
          context.endLine = endLine;
        }
      }
      if (
        context.filePath &&
        context.cwd &&
        context.startLine !== undefined &&
        context.endLine !== undefined
      )
        break;
    }
  }

  return context.filePath ||
    context.cwd ||
    context.startLine !== undefined ||
    context.endLine !== undefined
    ? context
    : undefined;
}

export function repairToolArguments(
  toolName: string,
  args: unknown,
  requestContext: ChatRequestContext | undefined,
  schema?: ToolSchema,
): unknown {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return args;

  const record = args as Record<string, unknown>;
  const required = new Set(schema?.required ?? []);
  const propertyTypes = schema?.propertyTypes ?? {};
  const needsStringField = (value: unknown, field: string): boolean =>
    required.has(field) && (typeof value !== "string" || value.trim().length === 0);
  const needsNumberField = (value: unknown, field: string): boolean =>
    required.has(field) && typeof value !== "number";
  const needsBooleanField = (value: unknown, field: string): boolean =>
    required.has(field) && typeof value !== "boolean";

  const coerceValue = (value: unknown, field: string): unknown => {
    if (typeof value !== "string") return value;
    const expectedType = propertyTypes[field];
    if (!expectedType) return value;
    if (expectedType === "number" || expectedType === "integer") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    if (expectedType === "boolean") {
      if (value === "true") return true;
      if (value === "false") return false;
    }
    return value;
  };

  const repaired: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    repaired[key] = coerceValue(value, key);
  }

  if (needsBooleanField(repaired.isRegexp, "isRegexp")) repaired.isRegexp = false;
  if (needsBooleanField(repaired.includeIgnoredFiles, "includeIgnoredFiles"))
    repaired.includeIgnoredFiles = false;

  // run_in_terminal: default value repairs do not need request context.
  // command is the only truly required arg; the rest have safe defaults.
  if (toolName.toLowerCase() === "run_in_terminal") {
    if (needsStringField(repaired.command, "command")) {
      return repaired;
    }
    return {
      ...repaired,
      ...(needsStringField(repaired.explanation, "explanation")
        ? { explanation: "Run command in terminal" }
        : {}),
      ...(needsStringField(repaired.goal, "goal") ? { goal: "Execute command" } : {}),
      ...(needsStringField(repaired.mode, "mode") ? { mode: "sync" } : {}),
      ...(needsNumberField(repaired.timeout, "timeout") ? { timeout: 30000 } : {}),
    };
  }

  if (!requestContext) return repaired;

  if (toolName.toLowerCase() === "read_file") {
    const inferredFilePath =
      requestContext?.filePath ??
      vscode.window.activeTextEditor?.document.uri.fsPath ??
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return {
      ...repaired,
      ...(needsStringField(repaired.filePath, "filePath") && inferredFilePath
        ? { filePath: inferredFilePath }
        : {}),
      ...(needsNumberField(repaired.startLine, "startLine")
        ? { startLine: requestContext.startLine ?? 1 }
        : {}),
      ...(needsNumberField(repaired.endLine, "endLine")
        ? { endLine: requestContext.endLine ?? 200 }
        : {}),
    };
  }

  if (toolName.toLowerCase() === "list_dir") {
    return {
      ...repaired,
      ...(needsStringField(repaired.path, "path") && requestContext.cwd
        ? { path: requestContext.cwd }
        : {}),
    };
  }

  return repaired;
}

export function isToolCallInput(args: unknown): args is Record<string, unknown> {
  return typeof args === "object" && args !== null && !Array.isArray(args);
}

export type { ChatRequestContext, ToolSchema };
