import * as vscode from "vscode";
import { convertMessagesToAnthropic } from "../src/anthropic-conversion";
import type { AnthropicContentBlock } from "../src/types";

function assistantWithToolCall(input: unknown) {
  return [
    {
      role: vscode.LanguageModelChatMessageRole.Assistant,
      content: [{ callId: "call-1", name: "lookup", input }],
    },
  ] as never;
}

function toolUseInput(messages: ReturnType<typeof assistantWithToolCall>): unknown {
  const result = convertMessagesToAnthropic(messages);
  // A lone assistant message is preceded by the synthetic user opener, so
  // the assistant message is the last one.
  const last = result.messages[result.messages.length - 1];
  const blocks = last.content as AnthropicContentBlock[];
  const toolUse = blocks.find((block) => block.type === "tool_use");
  return (toolUse as { input?: unknown } | undefined)?.input;
}

describe("convertMessagesToAnthropic tool_use input normalization", () => {
  it("preserves a plain-object argument unchanged", () => {
    expect(toolUseInput(assistantWithToolCall({ q: "sushi", limit: 3 }))).toEqual({
      q: "sushi",
      limit: 3,
    });
  });

  it("parses a JSON object string argument", () => {
    expect(toolUseInput(assistantWithToolCall('{"q":"sushi"}'))).toEqual({ q: "sushi" });
  });

  it("falls back to an empty object for an unparseable string argument", () => {
    expect(toolUseInput(assistantWithToolCall("{not json"))).toEqual({});
  });

  it.each([
    ["a JSON number string", "42"],
    ["a JSON string string", '"sushi"'],
    ["a JSON array string", "[1,2]"],
    ["a JSON null string", "null"],
    ["a JSON boolean string", "true"],
  ])("falls back to an empty object for %s", (_label, input) => {
    expect(toolUseInput(assistantWithToolCall(input))).toEqual({});
  });

  it.each([
    ["an array", [1, 2]],
    ["a number", 42],
    ["null", null],
    ["undefined", undefined],
  ])("falls back to an empty object for %s argument passed directly", (_label, input) => {
    expect(toolUseInput(assistantWithToolCall(input))).toEqual({});
  });

  it("keeps the tool_use block shape for a normalized input", () => {
    const result = convertMessagesToAnthropic(assistantWithToolCall("[1,2]"));
    const last = result.messages[result.messages.length - 1];
    const blocks = last.content as AnthropicContentBlock[];
    expect(blocks).toContainEqual({
      type: "tool_use",
      id: "call-1",
      name: "lookup",
      input: {},
    });
  });
});

describe("convertMessagesToAnthropic basics", () => {
  it("extracts system text and converts a user text message", () => {
    const messages = [
      {
        role: (vscode as never as { LanguageModelChatMessageRole: { System: number } })
          .LanguageModelChatMessageRole.System,
        content: [new vscode.LanguageModelTextPart("Be helpful")],
      },
      {
        role: vscode.LanguageModelChatMessageRole.User,
        content: [new vscode.LanguageModelTextPart("Hello")],
      },
    ];
    const result = convertMessagesToAnthropic(messages as never);
    expect(result.system).toBe("Be helpful");
    expect(result.messages).toEqual([{ role: "user", content: "Hello" }]);
  });
});
