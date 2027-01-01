# Contributing

> [!NOTE]
> **Maintenance status: as-is, no support.** This is a personal project. I do not provide setup or
> usage help, and issues and pull requests may be read, ignored, or closed without a reply —
> sometimes for months. Silence is not a decision. Forking is the intended path (MIT).
> Security issues: put `security` in the title.
>
> Everything below is setup, testing, and release notes — mainly for my own use, and for anyone
> who forks.

## Prerequisites

- [Bun](https://bun.sh/) ≥ 1.2 (package manager & runtime)
- [VS Code](https://code.visualstudio.com/) ≥ 1.104.0
- Git

## Setup

```bash
git clone https://github.com/hidenobunagai/opencode-go-provider.git
cd opencode-go-provider
bun install --ignore-scripts
bun run compile
```

## Development Workflow

### Build

```bash
bun run compile    # TypeScript compilation (tsc)
bun run watch      # Watch mode — recompiles on file change
```

### Testing

```bash
bun run test              # Run all tests (Jest)
bun run test -- --runInBand  # Run tests serially (recommended for CI)
bun run test:coverage     # Run tests with coverage report
```

Test files live in `tests/` and mirror the `src/` structure:
- `tests/api.test.ts` — API client and retry logic
- `tests/provider.test.ts` — Provider lifecycle, model discovery, and streaming (OpenAI + Anthropic paths)
- `tests/announcement.test.ts` — Action-announcement detection and nudge text
- `tests/tool-repair.test.ts` — Tool argument repair and dedup
- `tests/tool-parser.test.ts` — Tool call parsing from streaming output
- `tests/guidance.test.ts` — System prompt sanitization and guidance
- `tests/vision.test.ts` — Vision client integration
- `tests/tools.test.ts` — Language model tool registration
- `tests/extension.test.ts` — Extension activation/deactivation
- `tests/openai-conversion.test.ts` — OpenAI message/tool conversion and token estimation
- `tests/anthropic-conversion.test.ts` — Anthropic message conversion and tool_use input normalization
- `tests/responses-conversion.test.ts` — Responses API message conversion
- `tests/tokenizer.test.ts` — Token estimation for text, tool calls, tool results, and images
- `tests/usage.test.ts` — Usage/quota fetching
- `tests/usage-bar.test.ts` — Status bar usage display
- `tests/docs-inventories.test.ts` — Holds the hand-written file lists in this doc and `architecture.md` to what is on disk
- `tests/effort-decisions.test.ts` — Researched effort ladders: decisions file, resolution order, unverified reporting
- `tests/sse.test.ts` — SSE line reader: chunk-split lines, final-line flush, and the buffer-cap behaviours
- `tests/pi-ai-source.test.ts` — Where the Pi catalog gate reads pi-ai from: latest on npm, newest local copy offline

### Linting & Formatting

```bash
bun run lint       # ESLint check
bun run lint:fix   # Auto-fix lint issues
bun run format     # Prettier formatting
```

### Running the Extension

1. Open the project in VS Code.
2. Press `F5` to launch the Extension Development Host.
3. In the Extension Dev Host, open Copilot Chat (`Cmd/Ctrl + Alt + I`).
4. Select **OpenCode Go** from the model picker and enter your API key.

### Packaging

```bash
bun run package:vsix   # Creates opencode-go-provider-<version>.vsix
```

### Releasing & Publishing

1. Bump `version` in `package.json` and add a matching `## [x.y.z]` entry to `CHANGELOG.md` (enforced by `bun run check-changelog`, which also runs as part of `package:vsix`).
2. Commit the changes and push to `main` (CI runs lint, compile, tests with coverage, and VSIX packaging).
3. Build the release package:
   ```bash
   bun run package:vsix
   ```
4. Publish to the VS Code Marketplace using a publisher PAT (an Azure DevOps personal access token with the Marketplace **Manage** scope):
   ```bash
   export VSCE_PAT="your-publisher-pat"
   bunx vsce publish --packagePath opencode-go-provider-<version>.vsix
   ```
   Alternatives: `bunx vsce publish` packages and publishes in one step; `bunx vsce login HidenobuNagai` stores the PAT in the OS credential store so `VSCE_PAT` is not needed.
5. Verify the new version on the [Marketplace page](https://marketplace.visualstudio.com/items?itemName=HidenobuNagai.opencode-go-provider) (may take a few minutes to appear).

## Code Style

- **TypeScript strict mode** (`tsconfig.json`: `strict: true`)
- **2-space indentation** (Prettier)
- **No `any` types** — use `unknown` and type guards
- **No `as` casts for message parts** — use type guards from `message-parts.ts` (`hasTextValue`, `isToolCallPart`, `isToolResultPart`)
- **Explicit return types** on exported functions
- **`import * as vscode`** for VS Code API imports
- **`bun` for all package management** — do not use npm

## Adding a New Model

1. Add an entry to `FALLBACK_MODELS` in `src/types.ts`:
   ```typescript
   {
     id: "new-model-id",
     name: "New Model Name",
     displayName: "New Model Name",
     contextWindow: 262144,
     maxOutput: 65536,
     supportsTools: true,
     supportsVision: false,
     apiFormat: "openai",       // or "anthropic" for MiniMax models
     supportsThinking: true,     // shows Thinking Effort dropdown
     fixedTemperature: undefined, // set to a number to override temperature
   }
   ```
2. Verify the model works with both tool and non-tool requests.
3. If the model has unusual streaming behavior, add it to `REASONING_CONTENT_WORKAROUND_MODELS` in `src/constants.ts`.
4. Update `README.md` with the model name.
5. Run `bun run compile && bun run test -- --runInBand`.

### Model Property Reference

| Property | Type | Description |
|----------|------|-------------|
| `id` | `string` | Unique model identifier (used in API calls and `family` field) |
| `name` | `string` | Internal model name |
| `displayName` | `string` | User-visible name in the model picker |
| `contextWindow` | `number` | Maximum context window in tokens |
| `maxOutput` | `number` | Maximum output tokens |
| `supportsTools` | `boolean` | Whether the model supports function/tool calling |
| `supportsVision` | `boolean` | Whether the model natively supports image input |
| `apiFormat` | `"openai"` \| `"anthropic"` | API format (default: `"openai"`) |
| `fixedTemperature` | `number` \| `undefined` | Fixed temperature value (e.g., `1` for Kimi models) |
| `supportsThinking` | `boolean` \| `undefined` | Shows Thinking Effort selector in model picker |

## Thinking efforts

`supportedReasoningEfforts` (the model picker's Thinking Effort dropdown) comes from one of
three sources, in this order:

1. **`docs/effort-decisions.json`** — researched ladders, one entry per model:
   `"<id>": { "efforts": ["low", "high", "max"], "source": "<vendor doc URL / probe date>", "decided": "YYYY-MM-DD" }`.
   A decision always wins, so a researched ladder also survives a Pi regression.
   `"efforts": []` is a decision too: it records that the vendor offers no ladder (no picker).
2. **Pi's explicit `thinkingLevelMap`** (`opencode-go.json` in the pi-ai install) — the levels the
   vendor's own provider file declares; `sync:pi` copies them.
3. **Pi's generic default** (`reasoning: true`, no map) — nothing states the rungs. The sync
   leaves such an entry alone and lists it under `no ladder evidence`. That list is a **warning,
   not drift**: the Go gateway refuses every request without an active subscription, so a ladder
   neither source states cannot be measured from this repo at all, and failing the gate would
   wake the daily agent every morning for work it has no way to finish.

   **Read every protocol page, not just one.** A vendor splits its API reference by protocol
   (Chat Completions / Responses / Anthropic Messages) and the effort parameter may be
   documented on only one of them. Xiaomi documents `thinking: { type: enabled | disabled }`
   on the chat-completions and anthropic pages and `reasoning.effort` — with
   `none,minimal,low,medium,high,xhigh,max,ultra` — only on the Responses page.

   Record a decision only when a primary source states the ladder, and only for this gateway's
   transport (a ladder from another gateway does not carry over).
   A ladder published for Command Code, OpenRouter or a vendor's own endpoints does not transfer:
   each gateway accepts its own set of rungs. That mistake shipped once (11 ids recorded from
   Command Code's research on 2026-10-21) and had to be reverted.

`efforts: []` does not mean "does not think": it means the vendor exposes no effort parameter
(Sonnet 4.5, GLM-5, Kimi K2.6 and K2.7 Code have thinking on/off but no ladder), so the picker
stays off and the gateway default applies.

The rungs are the gateway's own enum (`minimal`, `low`, `medium`, `high`, `xhigh`, `max`); the
provider drops a configured value that is not in `supportedReasoningEfforts` at request time.

## Debugging

### Debug Logging

Toggle debug logging from the Command Palette: `OpenCode Go: Toggle Debug Logging`.

View logs: `OpenCode Go: Open Debug Log`.

Debug logs include:
- Provider lifecycle events
- API request/response metadata (no API keys)
- Tool call parsing and repair details
- Stream errors and retry events

## Project Structure

```
opencode-go-provider/
├── src/
│   ├── extension.ts          # Entry point
│   ├── provider.ts           # LanguageModelChatProvider
│   ├── types.ts              # Types + FALLBACK_MODELS
│   ├── api.ts                # HTTP client + retry
│   ├── openai-conversion.ts  # OpenAI message conversion
│   ├── anthropic-conversion.ts # Anthropic message conversion
│   ├── responses-conversion.ts # Responses API message conversion
│   ├── streaming/
│   │   ├── sse.ts            # Shared SSE line reader
│   │   ├── openai.ts         # OpenAI SSE parser
│   │   ├── anthropic.ts      # Anthropic SSE parser
│   │   ├── responses.ts      # Responses API SSE parser
│   │   └── shared.ts         # Shared streaming utilities
│   ├── announcement.ts       # Action-announcement detection + nudge
│   ├── message-parts.ts      # Type guards + part extractors
│   ├── tokenizer.ts          # Token estimator
│   ├── tool-parser.ts        # Text-embedded tool call parser
│   ├── tool-repair.ts        # Tool argument repair + dedup
│   ├── tools.ts              # Language model tool registration
│   ├── vision.ts             # Vision image-analysis client
│   ├── guidance.ts           # System prompt guidance
│   ├── output-channel.ts     # Debug logging
│   ├── usage.ts              # Quota fetch + status-bar text
│   ├── usage-bar.ts          # Status bar quota display
│   └── constants.ts          # Constants + workarounds
├── tests/                    # Jest test files
├── scripts/                  # Release helper scripts
├── docs/                     # Documentation
└── images/                   # Extension icon
```

## CI/CD

GitHub Actions workflow (`.github/workflows/ci.yml`):
1. **Lint** — ESLint
2. **Compile** — TypeScript `tsc`
3. **Test** — Jest with coverage
4. **Package** — VSIX creation (on tag)

Coverage reports are uploaded as artifacts on each CI run.
