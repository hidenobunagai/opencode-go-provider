# Change Log

## [0.1.99] - 2027-01-01

### Fixed

- **Anthropic tool_use inputs are now always JSON objects.** `parseToolUseInput` in the Anthropic conversion cast its result to `JsonObject` unchecked, so a tool-call argument string that parsed to a scalar, an array or null (e.g. `42`, `[1,2]`, `null`) — or a non-object argument passed through directly — produced a `tool_use` block whose `input` was not an object, which the Anthropic API rejects. Anything that is not a plain (non-array, non-null) object now falls back to an empty object, for both string and direct arguments. Covered by a new suite, `tests/anthropic-conversion.test.ts` (this module previously had no dedicated tests), and the suite is listed in `docs/contributing.md`. This release also bumps the lockfile's `js-yaml` copies to the patched 3.15.3 / 4.3.3 (GHSA-2xrw-5p2q-h55j, within the existing ranges) and adds time-limited OSV ignores for two new `glob` 13.0.7 advisories whose fixes are only in glob 15, outside the consuming range of the dev-only `@vscode/vsce` toolchain (not shipped in the VSIX).

## [0.1.98] - 2026-12-27

### Fixed

- **SSE lines from CRLF streams no longer carry a trailing carriage return.** `readSseLines` split the stream only on `\n`, so servers answering with CRLF line endings (the SSE spec permits CRLF, LF, or CR) yielded every line with a stray `\r` attached, and the three streaming callers only appeared unaffected because each happens to trim lines before parsing. The reader now strips a single trailing `\r` from each yielded line — in the main read loop and in the final flush — so a CRLF stream yields exactly the same lines as the equivalent LF stream, including when the `\r` and `\n` of one terminator arrive in different chunks. Interior carriage returns are preserved. Covered by three new tests in `tests/sse.test.ts` (CRLF normalization, a CRLF terminator split across chunks, and final-flush stripping with an interior CR preserved).

## [0.1.97] - 2026-12-26

### Added

- **Three new models in the bundled catalog**, synced from Pi (pi-ai 1.12.0): Kimi K3.2 Flash (`kimi-k3.2-flash`, 1,048,576 context, vision, OpenAI), SubQ Savant 1.4 (`subq-savant-1.4`) and SubQ Savant 1.5 (`subq-savant-1.5`) (4,194,304 context and output, vision, Responses API). All three offer the `low,high,max` thinking ladder, recorded in `docs/effort-decisions.json` with vendor sources: Moonshot's Model Parameter Reference for K3.2 Flash (Moonshot's own endpoint also accepts `medium`/`xhigh`, but the gateway's Pi map keeps three rungs) and Subquadratic's Chat Completions / Responses / Models pages for Savant. They are listed in `FALLBACK_MODELS`, `docs/models.md`, the README list and the bundled-catalog test.

## [0.1.96] - 2026-12-22

### Fixed

- **Tool-call de-duplication no longer discards nested argument values.** `buildToolCallCanonicalKey` built its canonical form with `JSON.stringify(args, sortedTopLevelKeys)`, but a replacer array is a whitelist applied at every depth, so nested keys that were not also top-level keys were silently dropped: `{ options: { query: "a" } }` and `{ options: { query: "b" } }` produced the same key, and a genuinely different repeat tool call could be suppressed as already completed. The canonical form is now produced by a recursive stable stringify (`stableStringifyToolArgs`) that sorts object keys at every depth and preserves all nested objects and arrays. Covered by new tests in `tests/tool-repair.test.ts` (nested values distinguished, nested key order ignored, array contents and order distinguished, missing nested keys distinguished).

### Added

- **Four new models in the bundled catalog**, synced from Pi (pi-ai 1.11.0): DeepSeek V4.1 Flash 1214 Fast, GLM-5.3 Fast, Kimi K3.1 Pro Fast and Muse Ember 1.1. The context window of `iceman-contributor-free` is corrected from 262,144 to 1,048,576 to match upstream.

## [0.1.95] - 2026-12-17

### Fixed

- **The lockfile's `semver` copies are bumped to the patched releases (5.7.3 / 6.3.2 / 7.8.6) for GHSA-rfgr-cjwv-66j6**, which the CI supply-chain scan flagged on the previous lockfile; all three fixes are within the existing dependency ranges and `semver` is dev-only tooling, not shipped in the VSIX.
- **Exhausted retries no longer throw away the server's error detail.** `fetchWithRetry` turned every retryable HTTP failure (429/502/503/504) into a synthetic `HTTP <status>` error and threw that when retries ran out, so callers never saw the response body or headers: a rate-limited user got no server detail and no `Retry-After`, and a 5xx got no status-specific guidance from `throwApiError`. `fetchWithRetry` now keeps the last response (cancelling the bodies of discarded attempts so connections can be reused) and returns it on exhaustion, exactly like the long-`Retry-After` early return; `throwApiError` then produces the detailed message. Network errors still throw the last error as before. Covered by new/updated tests in `tests/api.test.ts` (last response returned on exhaustion; the streaming 429 path now surfaces the rate-limit message instead of `HTTP 429`).

## [0.1.94] - 2026-12-12

### Fixed

- **Usage (quota) refreshes no longer issue a burst of identical requests.** `fetchOpenCodeGoUsage` was called on activation, after every chat response, on API-key changes and on demand, with no de-duplication or caching: simultaneous triggers each issued their own `GET /usage`. Concurrent calls for the same API key and user agent now share a single in-flight promise (mirroring the model-list fetch in `provider.ts`), and a successful result is reused for 30 seconds (`USAGE_CACHE_TTL_MS` in `src/constants.ts`), keyed by the API key so a key change never serves the previous key's figures. Errors are never cached, so the next refresh retries immediately. Covered by four new tests in `tests/usage.test.ts` (concurrent de-duplication, cache hit within the TTL and refetch after it, errors not cached, no cache sharing across API keys).

## [0.1.93] - 2026-12-11

### Added

- **Three models the daily sync found in Pi's catalog are now bundled and documented: `minimax-m4`, `muse-ember-1.1-free` and `subq-savant-1.4-free`.** Their context windows, output limits, vision flags and API formats come from pi-ai 1.9.0. `minimax-m4` is MiniMax's new flagship (1M context, 262,144 output, vision, Anthropic Messages). `muse-ember-1.1-free` is Meta's free Muse Ember 1.1 (1,048,576 context, 270,000 output, vision, OpenAI Responses). `subq-savant-1.4-free` is Subquadratic's free ultra-long-context Savant 1.4 (4,194,304 context, 4,194,304 output, vision, OpenAI Responses). All three appear in `FALLBACK_MODELS`, the docs tables, and the README list.

### Changed

- **The new models' thinking ladders are recorded in `docs/effort-decisions.json`.** `minimax-m4` takes `low,medium,high,xhigh,max`: MiniMax's Responses and Anthropic Messages references both state those five rungs (reasoning is always on, `none` returns HTTP 400, default `max`), and models.dev's `opencode-go` entry lists the same five; pi-ai carries no `thinkingLevelMap` for it. `muse-ember-1.1-free` takes `minimal,low,medium,high,xhigh,max` (unlike Muse Spark, Ember accepts `max`) and `subq-savant-1.4-free` takes `low,high,max` (`minimal`/`medium`/`xhigh` are only aliases of those); both match pi-ai 1.9.0's explicit `thinkingLevelMap`. `iceman-contributor-free` stays under `no ladder evidence`: no primary source states its rungs.
- **Updated `minimax-m3.1-flash` max output to 524,288 tokens** (previously `512,000`) in `FALLBACK_MODELS` and `docs/models.md` to match pi-ai 1.9.0.

## [0.1.92] - 2026-12-07

### Fixed

- **The dynamic model-list fetch can no longer hang or race with itself.** `OcGoChatModelProvider.fetchModels` used a bare `fetch()` with no timeout, unlike every other OpenCode Go request in the extension (usage 6s, chat 120s, SSE 60s per read): a stalled `/models` response left the promise pending forever, so `fireModelInfoChanged` never fired its change event and the refresh silently never completed. The fetch now passes `AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS)` (10s, in `src/constants.ts`), so a stall fails over to the bundled `FALLBACK_MODELS` like any other fetch error. Concurrent triggers (activation, API-key change, the manage command) also shared no guard and could run parallel `/models` requests that raced to overwrite the model map; `fetchModels` now de-duplicates onto a single in-flight promise and clears it when it settles, so a later trigger fetches fresh data again. Covered by two new tests in `tests/provider.test.ts` (abort signal passed to the fetch; concurrent triggers issue exactly one request and a post-completion trigger refetches). Two CI blockers on current main are also cleared in this release: the `modelConfiguration` cast in `src/provider.ts` is split into two statements so the file satisfies both formatters the repo gates on (oxfmt and Prettier disagreed on the wrapped cast, failing the format check for any PR touching the file), and the newly published glob advisory GHSA-c6wh-w8c3-cv3g is recorded in `osv-scanner.toml` on the same terms as the existing glob ignore (glob 13/7 are dev-only vsce/jest tooling, are not shipped, and the fix exists only in glob 14).

## [0.1.91] - 2026-12-04

### Added

- **Four models the daily sync found in Pi's catalog are now bundled and documented: `glm-5.4`, `hy4-flash`, `beam-contributor` and `step-5`.** Their context windows, output limits, vision flags and API formats come from pi-ai 1.8.0, and all four use OpenAI chat completions. `glm-5.4` is Z.AI's new flagship (1M context, 131,072 output, vision). `hy4-flash` is the paid tier of Tencent's lower-cost Hy4 tier already bundled as `hy4-flash-free` (1,048,576 context, 65,536 output, vision). `beam-contributor` is the contributor tier of Reflection AI's Beam 1.0 already bundled as `beam-free` (1,048,576 context, 131,072 output, text only). `step-5` is StepFun's new flagship (1M context, 65,536 output, vision). All four appear in `FALLBACK_MODELS`, the docs tables, the README list, and the bundled-model id list in `tests/provider.test.ts`.

### Changed

- **The new models' thinking ladders are researched and recorded in `docs/effort-decisions.json`.** `glm-5.4` takes `low,high,max`: Z.AI's Chat Completion reference states that GLM-5.4, GLM-5.3 and GLM-5.3-Flash support only those three `reasoning_effort` levels, and both gateway catalogs agree. `step-5` takes `low,medium,high,xhigh,max`: StepFun's Step 5 model page and Chat Completions reference state that Step 5 accepts all five, while Step 5 Preview keeps its three; pi-ai carries no `thinkingLevelMap` for this id and models.dev lists none, so this rests on the vendor documentation alone and clears it from `no ladder evidence`. `hy4-flash` takes `high` only, the same single rung as `hy4-flash-free`, `hy4` and `hy4-preview`, because both gateway catalogs agree and no Tencent reference states the enum. `beam-contributor` takes `low,medium,high,xhigh,max`, matching Reflection's documented `supported_efforts` for Beam 1.0 and both gateway catalogs; that the contributor tier serves the same model as `beam-free` is an assumption, since Reflection documents only one Beam model. `iceman-contributor-free` is unchanged under `no ladder evidence`.
- **Dev-tooling advisories refreshed so the supply-chain scan passes again.** The lockfile now resolves `cross-spawn` 7.1.2 (GHSA-ghv9-86vm-4v8m, critical, fixed within the existing `^7` range) and `glob` 13.0.7 (GHSA-3g3m-2fjr-6pw4, fixed within vsce's `^13` range), so the glob ignore for the latter is dropped. The `minimatch` advisories GHSA-g3hv-75wg-m249 (its time-boxed ignore had lapsed) and the newly published GHSA-c859-jr93-m5j4 are fixed only in minimatch 11, a new major outside eslint, typescript-eslint and vsce's `^10` ranges, so they are ignored in `osv-scanner.toml` until 2027-01-05 on the same terms as the existing glob ignore: the packages are dev-only tooling, are not shipped in the VSIX, and never receive untrusted patterns from this extension.

## [0.1.90] - 2026-12-01

### Fixed

- **A streaming line that completed in the chunk crossing the SSE buffer cap is no longer silently lost.** `readSseLines` (shared by the OpenAI, Anthropic and Responses streaming paths) cleared its whole assembly buffer as soon as the buffered partial line plus the incoming chunk exceeded 1 MB, discarding the beginning of a line that was about to complete in that very chunk; the remainder then parsed as malformed and the event vanished. The cap now applies only to the still-unterminated remainder after complete lines have been extracted, so completed lines are always delivered, and only a single line that never terminates past the cap is dropped (with its length logged), leaving the lines after it intact. The reader also gains its first test suite (`tests/sse.test.ts`), covering lines split across chunks, final-line flushing, and both cap behaviours. A newly published glob advisory (GHSA-qxr8-q827-836c, fixed only in glob 14) is also recorded in `osv-scanner.toml` on the same terms as the existing glob/minimatch ignores: glob 13 is dev-only vsce tooling, is not shipped, and never receives untrusted ignore patterns from this extension.

## [0.1.89] - 2026-11-26

### Added

- **Two models the daily sync found in Pi's catalog are now bundled and documented: `longcat-2.5` and `hungerg-free`.** Their context windows, output limits, vision flags and API formats come from pi-ai 1.6.1. `longcat-2.5` is the paid tier of Meituan's LongCat 2.5 already bundled as `longcat-2.5-free` (1M context, 262,144 output, vision, OpenAI chat completions). `hungerg-free` is an undisclosed stealth reasoning model, free for a limited time (1M context, 65,536 output, vision, OpenAI chat completions). Both appear in `FALLBACK_MODELS`, the docs tables, and the README list.

### Changed

- **Updated `hy4-preview` limits to a 1,048,576-token context and 65,536 output tokens** (previously `1,024,000` / `64,000`) in `FALLBACK_MODELS` and `docs/models.md` to match pi-ai 1.6.1.
- **The new models' thinking ladders are recorded or deliberately left open.** `longcat-2.5` gets an empty ladder in `docs/effort-decisions.json` (no Thinking Effort picker): LongCat's Chat Completions and Anthropic Messages references expose thinking only as an on/off switch plus a token budget, and models.dev's `opencode-go` entry marks its reasoning option as a toggle, the same decision as `longcat-2.5-free`, `longcat-2.0` and `longcat-2.5-preview-free`. `hungerg-free` has no recorded decision: its vendor is undisclosed, pi-ai gives it no `thinkingLevelMap`, and models.dev's empty `reasoning_options` is not evidence of "no ladder". It keeps the generic picker like `iceman-contributor-free`, and `sync:pi` lists both under `no ladder evidence` until a primary source states their rungs.

## [0.1.88] - 2026-11-21

### Added

- **Two models the daily sync found in Pi's catalog are now bundled and documented: `qwen4-max` and `hy4-flash-free`.** Their context windows, output limits, vision flags and API formats come from pi-ai 1.6.0. `qwen4-max` is Alibaba's 1M-context Qwen4 Max flagship (262,144 output, vision, Anthropic Messages). `hy4-flash-free` is Tencent's lower-cost Hy4 tier (1,048,576 context, 65,536 output, vision, OpenAI chat completions). Both appear in `FALLBACK_MODELS`, the docs tables, and the README list.

### Changed

- **Updated `kimi-k3` and `kimi-k3.1-pro` max output limits to `1,048,576` (`1048576`)** in `FALLBACK_MODELS` and `docs/models.md` to match pi-ai 1.6.0.
- **The new models' thinking ladders are researched and recorded in `docs/effort-decisions.json`.** `qwen4-max` takes `low,high,xhigh`: Alibaba Cloud Model Studio's `qwen4-max` reference documents `reasoning_effort` with `low`/`high`/`xhigh` (default `high`), and `models.dev`'s `opencode-go` entry lists the same three rungs. `hy4-flash-free` takes `high` only: pi-ai 1.6.0's `thinkingLevelMap` maps only `off` and `high`, and `models.dev`'s `opencode-go` entry lists `none,high`, matching `hy4` and `hy4-preview`. `iceman-contributor-free` is unchanged under `no ladder evidence`.

### Fixed

- **Retry waits are now abortable via `AbortSignal`, and long `Retry-After` responses are surfaced immediately.** When a caller aborts during a retry backoff, `fetchWithRetry` rejects promptly instead of waiting out the timer; responses whose `Retry-After` exceeds `MAX_RETRY_DELAY_MS` are returned to the caller right away instead of sleeping or failing opaquely.

## [0.1.87] - 2026-11-11

### Added

- **Two models the daily sync found in Pi's catalog are now bundled and documented: `hy4` and `longcat-2.5-free`.** Their context windows, output limits, vision flags and API formats come from pi-ai 1.5.2. `hy4` is Tencent's GA release of Hy4 (released 2026-11-04), succeeding `hy4-preview` with image input and a 1,048,576-token context (65,536 output, OpenAI chat completions). `longcat-2.5-free` is the free tier of Meituan's LongCat 2.5 (1M context, 262,144 output, vision). Both appear in `FALLBACK_MODELS`, the docs tables, and the README list; `hy4-preview` and `longcat-2.5-preview-free` stay bundled.

### Changed

- **The new models' thinking ladders are researched and recorded in `docs/effort-decisions.json`.** `hy4` takes `high` only: pi-ai's `thinkingLevelMap` maps only `off` and `high`, and models.dev's `opencode-go` entry lists effort values `none,high`, the same single rung as `hy4-preview`. `longcat-2.5-free` gets an empty ladder (no Thinking Effort picker): LongCat's Chat Completions and Anthropic Messages references expose thinking only as an on/off switch plus a token budget, and the gateway serves this id over chat completions with a toggle, so the `reasoning.effort` enum on LongCat's Responses page does not apply. This matches `longcat-2.0` and `longcat-2.5-preview-free`. `iceman-contributor-free` is unchanged: its vendor is still undisclosed and no source states its rungs, so `sync:pi` still lists it under `no ladder evidence`.

## [0.1.86] - 2026-11-03

### Added

- **Three models the daily sync found in Pi's catalog are now bundled and documented: `kimi-k3.1-pro`, `minimax-m3.1-flash` and `iceman-contributor-free`.** Their context windows, output limits, vision flags and API formats come from pi-ai 1.5.0. `kimi-k3.1-pro` is Moonshot's 1M-context K3.1 Pro (131K output, vision) and, like the other Kimi models, sends `temperature: 1` and goes through the `reasoning_content` workaround. `minimax-m3.1-flash` is the paid tier of the M3.1 Flash model already bundled as `minimax-m3.1-flash-free` (1M context, 512K output, vision, OpenAI chat completions). `iceman-contributor-free` is an undisclosed stealth model, free for a limited time (262K context, 131K output, text only). All three appear in `FALLBACK_MODELS`, the docs tables, and the README list.

### Changed

- **The new models' thinking ladders are researched and recorded in `docs/effort-decisions.json`.** `kimi-k3.1-pro` takes `low,high,max`: Moonshot's Chat Completions reference gives the K3.1 Pro series a `reasoning_effort` enum of exactly those three rungs, and pi-ai and models.dev's `opencode-go` entry agree for this gateway (where `kimi-k3` stays `max` only). `minimax-m3.1-flash` takes `low,medium,high,xhigh,max`, the same MiniMax Responses API ladder as its free tier. `iceman-contributor-free` has no recorded decision: the vendor is undisclosed, pi-ai gives it no `thinkingLevelMap`, and models.dev's empty `reasoning_options` is not evidence of "no ladder" (the MiMo ids, whose ladders Xiaomi documents, are listed the same way). It keeps the generic picker and `sync:pi` lists it under `no ladder evidence` until a primary source states its rungs.
- **A format/lint gate now runs in CI on changed files.** `.github/workflows/format.yml` and `scripts/format-check.sh` check the files a push or PR touches with oxfmt and oxlint (`.oxfmtrc.json`, with `dist/` skipped via `.formatignore`).

### Fixed

- **Dependency advisories cleared so the OSV scan passes.** `@azure/msal-node`, `fast-uri` and `undici` are bumped and pinned via `overrides`, and `qs` is bumped. The `deepmerge` advisory (GHSA-gcqx-w48m-w2h4) is ignored in `osv-scanner.toml`: it comes only from jest's test tooling, is not shipped in the extension, and has no fixed version. Two advisories published on 2026-10-30 against `glob` 13 (GHSA-3g3m-2fjr-6pw4) and `minimatch` 10/3 (GHSA-g3hv-75wg-m249) are ignored until 2026-12-03 for the same reason: they arrive only through vsce, eslint and jest, and the fixes exist only in new majors (`glob` 14, `minimatch` 11) that those tools do not accept yet.

## [0.1.85] - 2026-10-27

### Fixed

- **Tool-call and tool-result token estimation is now accurate, and the request-size pre-guard works as intended.** A new per-part estimator in the tokenizer replaces the flat fallback that under-counted tool payloads, so requests carrying large tool results in their history are measured correctly and the pre-flight guard can stop oversized requests before they are sent.

## [0.1.84] - 2026-10-23

### Added

- **Three models the daily sync found in Pi's catalog are now bundled and documented: `beam-free`, `minimax-m3.1-flash-free` and `step-5-preview`.** Their context windows, output limits, vision flags and API formats come from pi-ai 1.4.0; `beam-free` is Reflection AI's Beam 1.0 (501B/23B active, 1M context), `minimax-m3.1-flash-free` is the 1M-context M3.1 Flash tier (512K output), and `step-5-preview` is StepFun's three-rung flagship. All three appear in `FALLBACK_MODELS`, the docs table, and the README list.

### Changed

- **Every previously unverified thinking ladder is now researched and recorded in `docs/effort-decisions.json`.** The new models take `low,medium,high,xhigh,max` (`beam-free`, `minimax-m3.1-flash-free`) and `low,medium,high` (`step-5-preview`), from Reflection's model reference, MiniMax's Responses API and StepFun's reasoning guide respectively. Of the five ids the sync still flagged, `minimax-m3`, `qwen3.7-plus`, `longcat-2.0` and `longcat-2.5-preview-free` are recorded with an empty ladder: all four expose thinking as a toggle (Qwen/LongCat also a token budget), not as `reasoning_effort` rungs, so their Thinking Effort pickers are turned off and the gateway default applies. `kimi-k2.7-code` keeps its empty ladder — Moonshot only accepts `thinking.type=enabled` for it. `bun run sync:pi` now reports no ladder gaps.

### Fixed

- **`sync:pi --write` no longer leaves an empty-ladder decision half applied.** It dropped `supportedReasoningEfforts` but left `supportsThinking: true`, and the provider then fell back to a generic `low,medium,high,max` picker — silently undoing a recorded "no rungs" decision. The write path now turns the picker off when the resolved ladder is empty, while still leaving Pi-generic models alone when no decision exists.

## [0.1.83] - 2026-10-21

### Fixed

- **Restored the MiMo thinking ladders that 0.1.82 wrongly removed.** `mimo-v2.5`, `mimo-v2.5-pro`, `mimo-v2.6-flash` and `mimo-v2.6-pro` take `low,medium,high` after all. Xiaomi's **Responses API** reference documents `reasoning.effort` with `none, minimal, low, medium, high, xhigh, max, ultra` (`minimal`→`low`, `xhigh`/`max`/`ultra`→`high`), so all three rungs are accepted. 0.1.82 dropped them because only the Chat Completions and Anthropic pages had been read — both of those document `thinking: { type: enabled | disabled }` and no effort parameter at all. A vendor splits its API reference by protocol and the effort parameter may appear on just one page; read them all.

## [0.1.82] - 2026-10-21

### Fixed

- **Reverted 9 thinking-effort ladders that had been copied from a different gateway.** `minimax-m3`, `qwen3.7-plus`, `longcat-2.0`, `longcat-2.5-preview-free`, `mimo-v2.5`, `mimo-v2.5-pro`, `mimo-v2.6-flash` and `mimo-v2.6-pro` had been given `low,medium,high` from commandcode-goat-provider's research, and `qwen3.8-flash`/`qwen3.8-max` `low,medium,high,xhigh` the same way. Each gateway accepts its own set of `reasoning_effort` rungs, so another gateway's ladder is not evidence for this one — it was a guess. Those nine entries now carry no decision and keep whatever pi-ai implies; the two Qwen3.8 ids take `low,medium,xhigh`, which is what models.dev's `opencode-go` catalog (the gateway's own published data) states.
- **An unverified ladder no longer fails the gate.** It went to exit 1 in 0.1.80 on the reasoning that a warning had been ignored for months. That was wrong for this repo: the Go gateway answers "An active OpenCode Go subscription is required" to every request without one, so a ladder neither pi-ai nor models.dev states cannot be measured here at all. Failing would wake the daily agent every morning for work it cannot finish. The nine ids stay listed as a warning so the gap is not forgotten.

## [0.1.81] - 2026-10-21

### Fixed

- **Pinned `markdown-it` to 14.3.3 so the OSV scan passes.** Two advisories (GHSA-gfr2-rv44-r23c, GHSA-vfgh-jcmw-g37q) landed against 14.3.2, reached through `@vscode/vsce`. 14.3.3 carries the fix but was still inside the 7-day `minimumReleaseAge` cooldown, so `markdown-it` joins `minimumReleaseAgeExcludes` and `overrides` pins it.

## [0.1.80] - 2026-10-21

### Fixed

- **Every bundled model now has a researched thinking-effort ladder, and an unresearched one fails the gate.** `docs/effort-decisions.json` was empty, so 11 reasoning models shipped whatever `inferModelInfo` guessed and `bun run sync:pi` only printed a warning — which the daily job treated as success. All 11 are now recorded with their sources: `qwen3.7-plus`, `qwen3.5-plus`-family default `low,medium,high`; `qwen3.8-flash` and `qwen3.8-max` `low,medium,high,xhigh` (pi-ai `openrouter:qwen/qwen3.8-max-0902` carries the explicit map, and models.dev's `low,medium,xhigh` is missing `high` for the documented `high: null` data-entry reason); `minimax-m3` and the MiMo family `low,medium,high`; `longcat-2.0` and `longcat-2.5-preview-free` `low,medium,high`; `kimi-k2.7-code` **no ladder**.
- **`kimi-k2.7-code` no longer offers a Thinking Effort picker.** Moonshot's docs are explicit that `reasoning_effort` is `Not supported` on K2.7 Code — thinking is always on and only `kimi-k3` takes `low`/`high`/`max`. An empty ladder is a decision, not a missing one.
- **`minimax-m3` now exposes thinking.** Its entry had no `supportsThinking`; pi-ai and models.dev both report `reasoning: true`, and the decision supplies the ladder.

### Added

- **`scripts/probe-efforts.ts`** — probes each `reasoning_effort` rung against the gateway with a live key, to corroborate vendor docs. It deliberately does not read OpenCode's credential store (there is no supported way to borrow the key) and says so instead of failing obscurely.

### Changed

- **`no ladder evidence` is drift, not a warning.** It exits 1 like commandcode-goat-provider's `EFFORTS UNVERIFIED`, and it is reported even when field diffs already failed the run, so the agent learns every gap in one pass. `--write` cannot resolve it — the rungs have to come from the vendor.

## [0.1.79] - 2026-10-20

### Added

- **14 models the daily sync had been dropping, now in the bundled fallback catalog (`src/types.ts`) and documented in `docs/models.md`.** `claude-haiku-5-5`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `qwen3.8-flash`, `mimo-v2.6-flash`, `mimo-v2.6-pro`, `grok-4.7`, `gpt-6-luna`, `muse-spark-1.3-contributor`, `hy4-preview`, `longcat-2.5-preview-free`, `cat-jam-free`, `space-bunny`, and `step-5-preview-free`. Values come from Pi's `opencode-go` data. Runtime `/models` discovery already listed these models, but with values guessed by `inferModelInfo`; the catalog now carries the real context windows, output limits, vision flags, and API formats, so they survive an API outage and appear correctly in `docs/models.md`. Four of them (`qwen3.8-flash`, `mimo-v2.6-flash`, `mimo-v2.6-pro`, `longcat-2.5-preview-free`) carry no `thinkingLevelMap` in Pi, so they fall back to the picker's default ladder and are marked as such in the docs.

### Fixed

- **`bun run sync:pi` no longer reports "in sync" while the catalog is missing models.** The comparison loop looked up each id Pi serves and skipped any id the catalog did not contain, so a newly released model produced no diff and the gate exited 0 — the daily job on homepi therefore saw "no drift" every morning and never woke the updater. Measured on 2026-10-20: 15 models had accumulated since 2026-10-05, 11 of them already present in Pi when that release was cut. Missing ids are now reported as drift (exit 1), and `--write` builds and appends their blocks instead of leaving the work to hand editing.
- **Transports this extension cannot speak are reported separately, not as drift.** `gemini-4-argon-contributor` is served by Pi over `google-generative-ai`, which has no client here; folding it into the diff would have woken an agent every day over something `--write` can never fix, and `piApiToOurs` would have misfiled it as OpenAI. Such models are listed as skipped instead. `typesafe-system-one` is treated the same way.
- **`tests/provider.test.ts` now ties the catalog to `docs/models.md`.** The existing completeness test compared against a hand-written id list, so adding a model to `src/types.ts` and forgetting the docs table passed CI — the same class of gap that let the catalog drift. Every bundled model's `displayName` must now appear as a row in the docs (44 models, 270 tests).

## [0.1.78] - 2026-10-09

### Changed

- **Synced model catalog with Pi AI.** Updated API format for `qwen3.7-plus` and `qwen3.8-max` from OpenAI to Anthropic Messages in bundled fallback models (`src/types.ts`) and documentation (`docs/models.md`), matching Pi's upstream provider data.
- **Pi comparison gate and thinking effort ladder records.** Fixed `sync-from-pi.ts` lookup keying to match bare model IDs rather than prefixed keys, and introduced `docs/effort-decisions.json` alongside `scripts/effort-decisions.ts` and `tests/effort-decisions.test.ts` to track and resolve researched reasoning effort ladders.
- **Documentation and maintenance.** Removed obsolete overview graphic and translated README to English.
- **Dependencies and CI.** Bumped dependencies (`brace-expansion`, `fast-uri`, `markdown-it`, `undici`) to clear OSV vulnerability scan, and updated `osv-scanner.toml` suppressions.

## [0.1.77] - 2026-09-17

### Changed

- **Tooling and tests only — no extension runtime changes (`src/` is untouched), so there is nothing to re-verify in Copilot Chat.** Everything in this version touches `.github/workflows/`, `package.json`'s `format` script, the two files in `scripts/`, `docs/contributing.md`, and a new test suite. Validation on this tree: lint, compile, 14 suites / 259 tests with coverage (thresholds intact), `bun run sync:pi` (27 models, in sync), and `bun run package:vsix`.
- **GitHub Actions moved to the majors that clear the Node 20 deprecation annotation.** `actions/checkout` v4 → v7 (`ci.yml`, `publish.yml`, `sync-cron.yml`), `actions/upload-artifact` v4 → v7 (`ci.yml`), and `peter-evans/create-pull-request` v6 → v8 (`sync-cron.yml`). The annotation comes from the actions themselves: only a version whose `action.yml` declares `using: node24` clears it, and no environment switch suppresses it — which is `checkout` v5, `upload-artifact` v6, and `create-pull-request` v8 at the minimum — so `upload-artifact` v6, which an earlier note had suggested, would have left the artifact upload annotated. These are the majors the house already runs (`opencode-zen-provider` and `commandcode-goat-provider` are on v7). The only `checkout` v7 change that could touch this repo is refusing fork-PR checkouts under `pull_request_target`/`workflow_run`, neither of which is used here; `publish.yml` picks the change up on this tag push, and `sync-cron.yml` is manual-only.
- **`bun run format` now covers `scripts/**/*.ts`.** The script covered `src/**` and `tests/**` only, so the two files in `scripts/` had drifted out of Prettier's shape (long lines in `check-changelog.ts`, wrapped calls in `sync-from-pi.ts`) while the house's other providers, which do include `scripts/**` in the same script, stayed clean. The glob is part of the script now and both files are formatted — formatting only, no behavior change, and no formatting gate is added to CI.

### Added

- **`tests/docs-inventories.test.ts` — the hand-written file lists are now held to what is on disk.** The three inventories in the docs are written by hand, and each had already rotted once: the test list in `docs/contributing.md` named a suite that never existed and omitted the four added since it was written (`6e056c8`), the module table in `docs/architecture.md` was one row short of the 24 modules (`f26d160`), and the project tree in `docs/contributing.md` repeated two rows while omitting `usage.ts` and `usage-bar.ts` (`3213651`). One new suite (3 tests) now compares all three against `src/**/*.ts` and `tests/*.test.ts`. Only membership is compared — what a row says about its module cannot be read off the tree — so a docs edit that adds or removes a row has to carry its list along; that coupling is the point, and a list that stops parsing fails loudly (an empty match set never equals a non-empty tree). `docs/contributing.md` gained the matching row for the new suite. Suite count 13 → 14, tests 256 → 259.

## [0.1.76] - 2026-09-16

### Fixed

- **Documentation only — no extension runtime changes (`src/` is untouched), so there is nothing to re-verify in Copilot Chat.** The release contains a single change: the `docs/architecture.md` module map.
- **`docs/architecture.md` module map now lists all 24 modules.** The hand-written table covered 23 of the modules under `src/`: diffing its rows against `src/*.ts` plus `src/streaming/*.ts` found exactly one gap (`streaming/shared.ts`) and no stale rows, while `docs/contributing.md` already listed that module — so the two documents disagreed. The missing row documents the shared `StreamState` (pending text/reasoning flush, tool-call emission and dedup), retry step-down (`getRetryReasoningEffort`, `REASONING_EFFORT_FALLBACK_ORDER`), pending-call emission, attempt snapshots, and truncation reporting that `streaming/openai.ts`, `streaming/anthropic.ts`, and `streaming/responses.ts` all import. Placed directly below `streaming/sse.ts` so the shared streaming infrastructure stays grouped ahead of the per-format parsers. Re-measured after the edit: 24 rows vs 24 files, no gap in either direction.

## [0.1.75] - 2026-09-15

### Changed

- **Release infrastructure and docs only — no extension runtime changes.** Everything in this version touches `publish.yml`, `sync-cron.yml`, the Jest config, `.gitignore` / `.vscodeignore`, and `docs/contributing.md`; `src/` is untouched, so there is nothing to re-verify in Copilot Chat.
- **Publishing is now tag-gated, and the release CLIs are pinned.** `publish.yml` runs `vsce publish` only when the ref is a `v*` tag, so a manual `workflow_dispatch` run validates the build instead of re-publishing the version already on the Marketplace and failing with "already exists". `vsce` now runs through `bunx` (the lockfile-pinned `@vscode/vsce`, the same tool `package:vsix` builds with).
- **Open VSX publishing dropped.** This extension only registers a GitHub Copilot Chat model provider (`languageModelChatProviders`), and Copilot Chat does not exist in the editors Open VSX serves, so a listing there cannot work.
- **Scheduled Pi sync dropped — the homepi watch publishes directly.** `sync-cron.yml` lost its daily cron and is now manual-only (`workflow_dispatch`, renamed "Pi Sync (manual)"); a second automatic path would open duplicate PRs for the same drift. The bundled model catalog is unchanged in this release.
- **Jest coverage now sees untested `src` modules.** `roots` gained `<rootDir>/src`, so `collectCoverageFrom: ["src/**/*.ts"]` can report a module no test imports yet at 0% — `CoverageReporter._addUntestedFiles` walks `context.hasteFS`, which `roots` scopes. Verified with a throwaway unimported module: it now shows up at 0% instead of vanishing from the report, and the normal run is unchanged (13 suites / 256 tests, 83.01% statements / 84.08% lines, thresholds intact).
- **`.commandcode/` ignored in git and in the VSIX.** It is local agent config synced from the Mac, so it no longer shows as an untracked leftover or ships in a local package.

### Fixed

- **`docs/contributing.md` corrected and given a maintenance stance.** Added the as-is / no-support / fork-first note (MIT) at the top. The project-structure tree no longer repeats `openai-conversion.ts` and `anthropic-conversion.ts`, and now lists the missing `usage.ts` and `usage-bar.ts` (24 modules, matching `docs/architecture.md`). The test list dropped the never-existing `tests/utils.test.ts` and now matches all 13 suites.

## [0.1.74] - 2026-09-09

### Changed

- **Hy3 max output synced with Pi / OpenCode Go.** `hy3` maxOutput is now 128,000 tokens (was 64,000), matching the current Pi AI catalog and the `inferModelInfo` fallback.
- **Dev dependencies updated.** `@dotenvx/dotenvx` 2.23.0, `eslint` 10.9.1, `typescript-eslint` 8.69.0.

### Fixed

- **Security: bumped `js-yaml` to clear OSV advisories.** `js-yaml` 4.3.1 → 4.3.2 and 3.15.1 → 3.15.2 (GHSA-2883-xcg3-v3hh), both transitive via the vsce publishing toolchain and Jest.

## [0.1.73] - 2026-09-03

### Added

- **`x-opencode-session` header on every OpenCode Go request.** Per request from OpenCode Go (requests missing this header may error starting 09/06), all API calls (`/chat/completions`, `/messages`, `/responses`, `/models`, `/usage`) now send a stable session ID. VS Code's language model provider API does not expose a conversation identifier, so the ID is generated once per extension activation (roughly one VS Code window session) — the closest stable "session" a third-party provider can attach. Manual `curl` calls against the API should add the same header.

## [0.1.72] - 2026-08-25

### Added

- **OpenCode Go quota in the status bar.** The extension now shows your remaining OpenCode Go usage (rolling 5h / weekly / monthly) in the VS Code status bar, mirroring the Pi go-usage extension: `Go 5h 1% · 週 16% · 月 76%`, with the full reset-countdown line in the tooltip. It refreshes on activation, after every chat response, and whenever the API key changes. The new `OpenCode Go: Show OpenCode Go Usage` command (or clicking the status item) shows the full quota line in a notification. When monthly usage crosses 80%, the status item turns warning-colored and a one-time warning toast is shown per crossing — no per-message spam.

## [0.1.71] - 2026-08-24

### Changed

- **Per-model Thinking Effort (reasoningEffort) synced with Pi / OpenCode Go.** The model picker now shows only the levels each model actually supports (from `pi-ai`'s `thinkingLevelMap`), e.g. `muse-spark-1.2-contributor: minimal,low,medium,high,xhigh` (no `max`), `longcat-2.0`/`grok-4.5: low,medium,high`, `deepseek-v4-flash: low,high,max`, `deepseek-v4-pro: high,max`, `gpt-5.6-luna: low,medium,high,xhigh,max`; `kimi-k2.6`/`k2.7-code` and MiniMax no longer show a thinking UI. Invalid stale selections are dropped or aliased (`max<->xhigh`), and retry step-down now respects the per-model list.
- **Full Pi context-window sync.** `FALLBACK_MODELS` and `inferModelInfo` now match `pi-ai/dist/providers/data/opencode-go.json` exactly: `deepseek 1M/384k`, `glm-5.1 202752/32768`, `glm-5.2/5.3 1M/131072`, `mimo-v2.5 1M/128k`, `hy3 256k/64k`, `kimi-k3 1048576/131072`, `qwen3.8-max 131072`, `gpt-5.6-luna 1.05M/128k`, `grok 500k/500k` (now Responses API, thinking `low,medium,high`), `ox 1M/131072`, `longcat-2.0`, `minimax-m2.7 204800`/`m3 1M` (vision), etc. `docs/models.md` tables and the Thinking capability matrix updated accordingly.

## [0.1.70] - 2026-08-22

### Added

- **Added support for DeepSeek V4 Flash Vision Exp** (`deepseek-v4-flash-vision-exp`) and **Ox Alpha Free** (`ox-alpha-free`), both verified live against `/chat/completions`. Vision Exp mirrors DeepSeek V4 Flash (262K context, 65K output) plus vision; Ox Alpha Free is registered with tools, vision, thinking support (reasoning effort honored), and the `reasoning_content` workaround. Dynamic inference now recognizes any `deepseek-*vision*` id as vision-capable.

## [0.1.69] - 2026-08-21

### Fixed

- **Refined Kimi K3 reasoning_content workaround registration and MiMo series vision inference logic.** `kimi-k3` is now explicitly registered in `REASONING_CONTENT_WORKAROUND_STATIC_SET`, and dynamic inference for MiMo models (`inferModelInfo`) now recognizes all modern MiMo models (including `mimo-v2.5-pro`) as vision-capable, keeping only `mimo-v2-pro` text-only.

### Added

- Added full model catalogue validation and capability inference tests covering all 27 OpenCode Go models in the test suite.

## [0.1.68] - 2026-08-15

### Fixed

- **Fixed chat failures on Muse Spark 1.2 Contributor ("tools[N] did not match any supported type").** Some VS Code tools carry no `inputSchema`, so the Responses API request sent `function` tools without a `parameters` field. OpenAI's backend accepts that, but the strict Meta backend behind Muse Spark rejects the tool. `convertToolsToResponses` now defaults a tool's `parameters` to an empty object schema (`{ "type": "object", "properties": {} }`) when the schema is missing. Verified end-to-end against the `/responses` endpoint (200/completed).

## [0.1.67] - 2026-08-15

### Added

- **Added support for Muse Spark 1.2 Contributor** (`muse-spark-1.2-contributor`). Registered in the fallback model list (1M-token context window, 131,072 max output, vision, tools, and thinking support, **Responses API format** — served from the `/responses` endpoint like GPT 5.6 Luna). Dynamic inference now recognizes the `muse-` prefix with the same Responses-API profile, and the model is included in `THINKING_MODELS` for the minimum output-budget floor.

## [0.1.66] - 2026-08-15

### Added

- **Added support for GLM-5.3** (`glm-5.3`). Registered in the fallback model list (202,752-token context window, 131,072 max output, tools and thinking support, OpenAI format — mirrors GLM-5.2). Dynamic inference already covered it via the `glm` prefix.

## [0.1.65] - 2026-08-09

### Changed

- **Aligned sampling parameters with the OpenCode CLI for parity with OpenCode usage.**
  - **Qwen models** now send `temperature: 0.55` and `top_p: 1` (CLI defaults) instead of 0.7.
  - **MiniMax M2.5/M2.7** now send `temperature: 1` and `top_p: 0.95` (CLI defaults) instead of 0.7.
  - **Kimi K2.5** now sends `top_p: 0.95` (CLI default) alongside the existing `temperature: 1`.
  - Models without a CLI-defined sampling default (GLM, DeepSeek, MiMo, Grok, MiniMax M3, GPT 5.6 Luna, Hy3, Kimi K3) no longer force `temperature: 0.7`; the request omits `temperature` so the provider's server-side default applies, matching OpenCode CLI behavior.
- **Thinking models now send `max_tokens` instead of `max_completion_tokens`.** The zen/go proxy silently ignores `max_completion_tokens` (verified 2026-08: a request with `max_completion_tokens: 2048` produced 3989 output tokens), so the previous 16K output-budget floor never reached the server. The 16K floor and the retry budget-doubling logic now take effect via `max_tokens`.

### Added

- `fixedTopP` field on `OcGoModelInfo` for per-model top_p defaults, mirroring the OpenCode CLI's per-model sampling defaults.
- Tests covering CLI-parity sampling (Qwen 0.55/1.0, MiniMax M2 1.0/0.95, MiniMax M3 no fixed values, no temperature for unconfigured models) and `max_tokens` (not `max_completion_tokens`) for thinking models.

## [0.1.64] - 2026-08-04

### Added

- **Added support for Qwen3.8 Max** (`qwen3.8-max`). Registered in the fallback model list (1M context window, 65k max output, vision, tools, and thinking support, OpenAI format — mirrors Qwen3.7 Max). Dynamic inference already covered it via the `qwen` prefix.

## [0.1.63] - 2026-08-01

### Changed

- Updated the marketplace description: the README supported-models list now includes **GPT 5.6 Luna** and **Hy3**.

## [0.1.62] - 2026-08-01

### Added

- **Added support for GPT 5.6 Luna** (`gpt-5.6-luna`). The model uses OpenAI's **Responses API** (`apiFormat: "responses"`), so a new streaming handler was implemented for the `/responses` endpoint: messages are converted to Responses input items (`message` / `function_call` / `function_call_output`), native `function_call` items are assembled from `response.function_call_arguments.delta` events, and reasoning summaries stream through `response.reasoning_summary_text.delta` / `response.reasoning_text.delta`. It has a 400K context window (272K input + 128K output), vision, tools, and thinking support, with `store: false` and `max_output_tokens` for privacy and budget control.
- **Added `hy3` (Hy3)** to the fallback model list. `hy3` is the current model ID on OpenCode Go; `hy3-preview` is kept for backward compatibility.
- Added a `THINKING_MODELS` set so Responses-API reasoning models (e.g. GPT 5.6 Luna) get the same minimum output budget floor as `reasoning_content` workaround models.

### Changed

- Registered `gpt` and `hy3` marketplace keywords for model discoverability.

### Fixed

- **GPT 5.6 Luna now appears in the model picker and works end-to-end.** Previously the model existed on the OpenCode Go API but was not registered in the extension, so it could not be selected, and no client existed for the `/responses` endpoint.

## [0.1.61] - 2026-07-17

### Fixed

- **Fixed severe token underestimation for Japanese/Chinese/Korean input.** The lightweight token estimator counted every character as ½ token, which undercounts CJK text by about half and could let over-limit requests slip through to the API and fail with 400 errors. CJK and full-width characters now count as ~1 token each.
- **Fixed invisible thinking output on MiniMax models (Anthropic path).** `thinking_delta` events were accumulated but never shown. They are now surfaced like in the OpenAI path, and the retry-visibility semantics were aligned so reasoning-only retries still work.
- **Fixed unbounded `reasoningCache` growth.** The cache mapping message text to reasoning content is now a 50-entry LRU.
- **Fixed chat history pollution from the vision model-switch notice.** "Switching to X for image analysis" is now logged to the debug channel only, consistent with the silent-retry policy.

### Changed

- **Extracted a shared SSE line reader** (`streaming/sse.ts`) used by `api.ts` and both streaming paths, removing duplicated timeout/buffer/flush logic.
- **Documentation overhaul**: fixed stale model docs (dynamic model discovery, added Kimi K3 and Grok 4.5), added a model quirks/workaround matrix to `docs/models.md`, and documented the release & marketplace publishing steps in `docs/contributing.md`.
- **Removed no-op tokenizer preload/dispose functions** and tracked dropped unparseable native tool calls in attempt snapshots for better diagnostics.
- Added Anthropic streaming tests (thinking display, reasoning-only retry, tool-call nudge).

## [0.1.60] - 2026-07-17

### Fixed

- **Fixed turns ending with an action announcement but no tool execution (e.g. Kimi K3).** Previously, when a model ended its turn with text like "テストを実行します。" ("I will run the tests.") without emitting the corresponding tool call, the agentic loop silently ended before the announced action ever happened. The streaming handlers now detect such action announcements (Japanese, English, and Chinese endings) while the announcement text is still buffered and unseen, replay it as an assistant message, and append a nudge asking the model to emit the tool call it announced — within the existing retry budget, so behavior stays bounded. If the model still does not emit a tool call, the announcement is shown as a normal final answer.
- **Fixed reasoning-only retry storms when Thinking Effort is left at "Default".** Previously, retries for thinking models repeated the request with the same (unset) reasoning effort, so the model could burn the entire output budget on internal reasoning again and again. Retries now force `reasoning_effort: "low"` for thinking models when no explicit effort is configured, letting the model produce visible output on the first retry in the common case. Explicitly configured efforts keep their step-down schedule (xhigh → high → medium → low).

### Changed

- **Retries no longer write `(Retrying...)` text into the chat.** These markers were persisted in the conversation history, spammed the user on flaky models, and could confuse the model on later turns. Retries are now silent (details remain in the debug log); VS Code's own progress indicator covers the wait. Final-attempt fallbacks (truncation warning, "no visible response" message) are unchanged.
- **Strengthened tool-use grounding guidance.** The system prompt now explicitly tells models never to end a response by announcing a future action, and to emit the tool call immediately in the same response instead.

## [0.1.59] - 2026-07-17

### Added

- **Added support for Kimi K3 and Grok 4.5.** Registered `kimi-k3` (1M context window, 262k max output, supports vision, fixed temperature of 1, supports thinking effort) and `grok-4.5` (500k context window, 65k max output, supports vision) as fallback models and updated the dynamic inference logic to identify them correctly when fetched dynamically from the API.
- Added `grok` keyword to `package.json`.

## [0.1.58] - 2026-07-16

### Fixed

- **Fixed missing retries and silent failures for truncated/incomplete text-embedded tool calls.** Previously, `hasVisibleOutput` mistakenly considered buffered text that had not yet been reported to the user as "visible output". This prevented the extension from retrying when a response got cut off in the middle of outputting a text-embedded tool call (e.g. XML-style tool calls used by Cline/Roo Code). Furthermore, `hasIncompleteToolCall` did not scan the scanner's internal buffer for unclosed tags/delimiters. We now correctly track only _actually emitted_ user-visible output and inspect the scanner buffer, ensuring that any cut-off or incomplete tool calls are reliably retried with a larger budget.

## [0.1.57] - 2026-07-14

### Fixed

- **Fixed reasoning-only retry loop and truncation errors on thinking models (DeepSeek V4, Kimi K2.6, etc.).** Previously, the extension completely omitted `max_tokens` and `max_completion_tokens` parameters for reasoning models. This fallback caused the API to use its server-side default limit (typically 4096 tokens), which was easily exhausted during long reasoning steps and truncated responses midway (0 visible content). We now pass the standard `max_completion_tokens` parameter for thinking models (ensuring it is at least 16K and capped at the model's maximum output limit), giving the model plenty of budget to reason and produce answers without getting cut off.

## [0.1.56] - 2026-07-13

### Added

- **Added unit tests for `guidance`, `tool-parser`, and `incremental-json` modules.** Test coverage improved with 28+18+27 test cases respectively.
- **Added project documentation** (`docs/architecture.md`, `docs/contributing.md`, `docs/models.md`) with architecture overview, setup guide, and complete model reference.
- **Added type guard functions** (`hasTextValue`, `isToolResultPart`, `isToolCallPart`) in `message-parts.ts` for safer type narrowing.
- **Added coverage measurement** with 50% threshold and CI artifact upload.

### Changed

- **Replaced `as` casts with type guard functions** in `tool-repair.ts` for improved type safety.
- **Added clarifying comments** to empty catch blocks.
- **Replaced `globalThis` output channel** with module-private output channel variable.
- **Removed dead `MODEL_TOKENIZER_MAP`** and unused `modelId` params from tokenizer.

## [0.1.55] - 2026-07-02

### Fixed

- **Fixed tool execution cutting off midway for Opencode Go models.** Previously, native tool calls were validated and deleted early during streaming if the accumulated JSON structure happened to be complete (such as when the model streams a nested object like `ArtifactMetadata` first). This caused subsequent fields to be ignored and the conversation to hang. Now, the extension buffers native tool calls and only validates and emits them when the model starts outputting normal text/reasoning or when the stream finishes.
- **Fixed broken reasoning_effort and retry unit tests.** Updated tests to align with the new `reasoningEffort` configuration schema.

## [0.1.54] - 2026-06-30

### Fixed

- **Fixed chat getting stuck mid-response due to SSE stream read timeout.** Previously, each `reader.read()` call during SSE streaming had no timeout. If the server paused mid-stream (e.g., during a long generation), the extension would hang indefinitely waiting for data. Now a 60-second per-read timeout races each read; if the timeout fires, the stream is cancelled and the retry loop re-establishes a new connection.
  - OpenAI SSE path (`api.ts`): per-read timeout with stream cancellation.
  - Anthropic SSE path (`anthropic.ts`): same timeout logic.
  - Both paths added a 1 MB safety cap on the SSE buffer to prevent unbounded memory growth.

### Changed

- **Added visible retry progress for OpenAI-format models.** When the extension retries a failed attempt (reasoning-only, empty-response, truncated, mid-response-stop), the user now sees a progress message like `"(Retrying...)"` in the chat, matching the existing Anthropic path behavior. Previously, retries happened silently and the chat appeared to have stopped.

## [0.1.53] - 2026-06-28

### Fixed

- **Fixed chat getting stuck mid-response when the model hits its output token budget.** Previously, if a model produced even one character before exhausting its token budget (`finish_reason: "length"` / `stop_reason: "max_tokens"`), no retry was attempted because all retry conditions required zero visible output. The response was silently truncated, appearing to the user as if the chat had stopped mid-sentence. Now the extension retries with a larger budget, and if retries are exhausted, a truncation warning is shown.
  - OpenAI handler: new `finish_reason === "length"` retry condition (bypasses `hasVisibleOutput` gate).
  - Anthropic handler: captures `stop_reason` from `message_delta` events; new `stop_reason === "max_tokens"` retry condition.
  - Both handlers emit `_⚠️ The response was automatically truncated._` when retries are exhausted.

## [0.1.52] - 2026-06-27

### Changed

- **Replaced model-variant approach with a dedicated Thinking Effort dropdown.** Instead of listing separate model variants (e.g. `DeepSeek V4 Flash (Max)`), each reasoning model now shows a single entry with a configurable "Thinking Effort" dropdown (Default / Max / High / Medium / Low) directly in the model picker. This matches how the native OpenCode provider works in VS Code Copilot Chat.
  - Uses `configurationSchema` (non-public Copilot Chat API) to render the dropdown.
  - The selected effort is sent as `reasoning_effort` in the API request body.
  - "Default" lets the model decide; "Max" sends maximum reasoning effort.
  - Affects GLM-5/5.1/5.2, Kimi K2.5/K2.6/K2.7 Code, Qwen3.5/3.6/3.7 Plus/Max, MiMo V2 Pro/Omni/2.5 Pro/2.5, DeepSeek V4 Pro/Flash, and HY3 Preview.

## [0.1.51] - 2026-06-27

### Added

- **Added Thinking Effort variants for all reasoning models.** Each reasoning model now has variants (e.g. `:max`, `:high`) that let you control how much effort the model spends on reasoning before responding. Selectable from the model picker in VS Code Copilot Chat.
  - **GLM-5, GLM-5.1, GLM-5.2** — new `:max` (Max) variant for maximum reasoning effort.
  - **Kimi K2.5, K2.6, K2.7 Code** — new `:max` (Max), `:high`, `:medium`, `:low` variants for fine-grained reasoning control.
  - **Qwen3.5 Plus, Qwen3.6 Plus, Qwen3.7 Plus, Qwen3.7 Max** — new `:max` (Max) variant.
  - **MiMo-V2-Pro, MiMo-V2-Omni, MiMo-V2.5-Pro, MiMo-V2.5** — new `:max` (Max) variant.
  - **HY3 Preview** — new `:max` (Max) variant.

## [0.1.50] - 2026-06-27

### Fixed

- **Restored accidentally removed models in `FALLBACK_MODELS`.** Kimi K2.5, MiMo-V2-Pro, MiMo-V2-Omni, MiniMax M2.5, Qwen3.5 Plus, and HY3 Preview were missing from the list and are now selectable again.
- **Fixed Qwen model `apiFormat`.** Qwen3.6 Plus, Qwen3.7 Plus, and Qwen3.7 Max were incorrectly set to `anthropic` instead of `openai`.
- Restored missing tiktoken encoder mappings for the restored models.

### Added

- **Added `glm-5.2` (GLM-5.2)** to the `FALLBACK_MODELS` list. Mirrors GLM-5.1 with 202,752 context window and OpenAI API format.

## [0.1.49] - 2026-06-14

### Changed

- **Updated supported models list in `FALLBACK_MODELS` to match the latest OpenCode Go offerings:**
  - Added **Kimi K2.7 Code** (`kimi-k2.7-code`) and configured it for the reasoning content workaround.
  - Added **Qwen3.7 Plus** (`qwen3.7-plus`).
  - Switched Qwen models (`qwen3.6-plus`, `qwen3.7-plus`, `qwen3.7-max`) to use the **Anthropic Messages API format** (`apiFormat: "anthropic"`) as specified by OpenCode Go's updated endpoints.
  - Removed deprecated models: `kimi-k2.5`, `mimo-v2-pro`, `mimo-v2-omni`, `minimax-m2.5`, `qwen3.5-plus`, and `hy3-preview`.

## [0.1.48] - 2026-06-01

### Added

- **Added newly available OpenCode Go models to the bundled `FALLBACK_MODELS` list.** The `/models` endpoint now returns models that were not yet selectable in the extension:
  - **Qwen3.7 Max** (`qwen3.7-max`) — 1M context, vision, OpenAI format (mirrors Qwen3.6 Plus).
  - **MiniMax M3** (`minimax-m3`) — Anthropic Messages API format (mirrors MiniMax M2.7).
  - **HY3 Preview** (`hy3-preview`) — 256K context, OpenAI format.
- Registered tiktoken encoder mappings (`gpt-4o`) for the three new models.

## [0.1.47] - 2026-05-24

### Changed

- **Encouraged parallel tool calling in system prompt guidance.** Instructed the model to emit independent tool calls in parallel within a single response (e.g., editing multiple sections/files or reading multiple files) instead of sequentially across multiple turns, minimizing user prompts and round-trips.

## [0.1.46] - 2026-05-24

### Added

- **Implemented native VS Code `LanguageModelThinkingPart` support when available.** Allows thinking content from reasoning models (like DeepSeek V4) to be rendered using the native VS Code API without polluting text output.
- **Added a clean Markdown blockquote fallback for thinking process display.** When native `LanguageModelThinkingPart` is not supported, the extension streams reasoning content inside a blockquote formatting block (`\n> **[思考プロセス (Thinking Process)]**\n> `) ending with a divider, keeping it clearly distinct from normal response content.
- **Implemented round-trip reasoning content caching and extraction.** Extracted blockquote formatting cleanly from chat logs, and introduced an in-memory `reasoningCache` to map assistant replies to their respective thinking history to maintain context on subsequent turns.

## [0.1.45] - 2026-05-24

### Added

- **Implemented HTML `<details>` details-block streaming and round-tripping for reasoning content.** Models that support thinking output now stream reasoning content inside an HTML `<details>` details block to hide it behind a disclosure widget by default in the chat UI.
- **Added comprehensive unit tests for details-block reasoning extraction and message conversion.** Validated details-block reasoning round-tripping, tiktoken preloading, and caching behaviors.

### Fixed

- **Improved retry state-tracking with `hasEmittedNormalOutput`.** Introduced state tracking inside `StreamState` to ensure retry logic correctly determines if a model successfully produced normal visible output vs only thinking process content, hardening fallback behavior on empty responses.
- **Gracefully handled details-block termination during retries.** The extension now explicitly closes the active reasoning details block before transitioning to a retry attempt or fallback messaging.

## [0.1.44] - 2026-05-16

### Fixed

- **Improved model picker compatibility by explicitly marking models as user-selectable.** Each contributed model now sets `isUserSelectable: true`.
- **Added startup diagnostics for model-picker visibility.** On activation, the extension now logs the result of `vscode.lm.selectChatModels({ vendor: "opencode-go" })` (count and IDs), making it clear whether VS Code can resolve selectable models for the vendor.

## [0.1.43] - 2026-05-16

### Fixed

- **Removed runtime dependency on `@dqbd/tiktoken` to eliminate startup `MODULE_NOT_FOUND` errors.** Token estimation now consistently uses the built-in lightweight character-based estimator, so missing native/WASM artifacts cannot break extension startup diagnostics.
- **Hardened provider registration and model-discovery diagnostics.** Added explicit debug logs for provider registration success/failure and `provideLanguageModelChatInformation` calls so model picker issues can be traced directly from the `OpenCode Go` output channel.
- **Normalized model capability shape for compatibility.** `toolCalling` is now returned as a boolean capability.

## [0.1.42] - 2026-05-16

### Fixed

- **Fixed OpenCode Go models not appearing in the model picker after VS Code 1.104 update.** VS Code 1.104 finalized the `LanguageModelChatProviders` API and removed support for the `configuration` field in the manifest contribution. The provider now uses `managementCommand` instead, which is the correct format for the stable API.

## [0.1.41] - 2026-05-16

### Fixed

- **Restored OpenCode Go model visibility in the chat model picker after recent VS Code updates.** The provider configuration no longer requires `apiKey` in settings, so models remain selectable when the key is managed via SecretStorage/command-based setup.

## [0.1.40] - 2026-05-04

### Fixed

- **Reduced empty-response failures for OpenAI/DeepSeek streaming paths.** The extension now retries not only reasoning-only responses, but also fully silent stream terminations and incomplete tool-call stops, which were previously more likely to fall through to no visible output.
- **Empty responses now fail more gracefully when retries are exhausted.** If a model still produces no visible text or tool calls after all retries, the extension returns an explicit fallback message instead of letting VS Code surface the generic "Sorry, no response was returned" message.

### Added

- **Replay-ready diagnostics for no-output incidents.** When OpenAI/DeepSeek retries are exhausted with no visible output, the extension now captures the exact request payloads and attempt metadata in the `OpenCode Go` output channel so problematic requests can be replayed directly against `/chat/completions`.
- Added `bun run measure:deepseek` and `bun run measure:deepseek:json` helper scripts to measure `deepseek-v4-flash:max` / `deepseek-v4-pro:max` behavior directly against `/chat/completions`.

## [0.1.39] - 2026-05-02

### Fixed

- **Made DeepSeek retry attempts more effective for Flash/Max and other thinking variants.** On empty-response retries, the extension now reduces `reasoning_effort` step by step (`xhigh -> high -> medium -> low`) instead of retrying with the same settings, which helps models that frequently end with only internal reasoning and no visible output.
- Retry attempts are no longer emitted into the chat transcript as `Retrying...` text; they are logged only in debug output.

## [0.1.38] - 2026-05-02

### Fixed

- **Restored retries for thinking-model empty responses** without reintroducing explicit `max_tokens`. DeepSeek and other reasoning-heavy paths can again retry when the upstream returns only reasoning content or stops mid-response, reducing cases where VS Code falls back to "Sorry, no response was returned."

## [0.1.37] - 2026-04-30

### Removed

- **Silenced the "no text content" diagnostic** that appeared when the API occasionally returned an empty response. OpenCode Go itself never shows this message — it handles empty responses silently. The diagnostic was alarming users with a misleading token-budget warning.

## [0.1.36] - 2026-04-30

### Fixed

- **Removed spurious "(Retrying with increased output token budget...)" noise for thinking models (DeepSeek, Kimi).** Since v0.1.35 no longer sends `max_tokens` to thinking models, the retry loop with doubled budgets had no effect — the API already manages reasoning/output balance internally. Retries are now skipped for thinking models entirely.

## [0.1.35] - 2026-04-30

### Fixed

- **Removed false-positive "stopped mid-task" diagnostic** that appeared after successful responses. The message was incorrectly triggered by a condition that checked `!sawToolCall && emittedCanonicalKeys.size > 0`, which fired whenever the model produced a text-only response after previously emitting tool calls in the conversation history.

## [0.1.34] - 2026-04-30

### Fixed

- **Critical:** Thinking models (DeepSeek V4, Kimi K2) no longer receive `max_completion_tokens` / `max_tokens` in API requests. The OpenCode Go API balances reasoning vs visible output internally; overriding with explicit limits caused the model to exhaust the entire budget on internal reasoning, producing zero visible text or tool calls. This eliminates the frequent "stopped mid-response" failures.
- Mid-response stop detection: when a model starts producing tool calls but stops before completing any, the extension now retries with increased token budget.
- Extended automatic retry from 1 to 3 attempts with exponentially increasing budgets each time.

### Performance

- Token counting now uses cached tiktoken encodings instead of allocating/freeing per call.
- Incomplete JSON tool call fragments are detected structurally before attempting `JSON.parse`, avoiding unnecessary parse failures.
- Stateful tool call scanner replaces regex-based text-embedded tool call parsing for more efficient incremental processing.
- Removed OpenAI SSE fallback parser from Anthropic streaming path.
- System prompt guidance compressed to reduce token overhead.
- Dynamic context window safety margin: 1% of model context window (minimum 2048 tokens), replacing the flat 4096 across all models.
- Improved retry with snapshot-based tool call deduplication so already-emitted calls aren't repeated on retry.

## [0.1.33] - 2026-04-29

### Fixed

- Made the mid-task stop diagnostic message cover additional causes (upstream disconnect, internal model error) beyond just token budget exhaustion.

## [0.1.31] - 2026-04-29

### Fixed

- When a reasoning model (DeepSeek V4, Kimi K2) exhausts its token budget mid-task with partial text output and no tool calls, the extension now appends a diagnostic note explaining the likely cause instead of leaving the user with an incomplete-looking response.

## [0.1.30] - 2026-04-29

### Fixed

- Fixed `imageInput` capability to respect `supportsVision` per model. Previously all models claimed `imageInput: true`, causing VS Code to attempt clipboard reads for non-vision models and fail with "Cannot read clipboard".
- Fixed vision fallback path to use the fallback model's `apiFormat` instead of the original model's format, preventing API format mismatch hangs.
- Added error handling around `processImagesForNonVisionModel` so image analysis failures report a user-facing message instead of silently throwing.

## [0.1.29] - 2026-04-29

### Changed

- Translated README Japanese text to English throughout.

## [0.1.28] - 2026-04-28

### Fixed

- When a model produces only internal reasoning/thinking content without visible text, the extension now emits a diagnostic message explaining the situation instead of silently returning nothing. This primarily affects reasoning models (DeepSeek V4, Kimi K2) whose token budget may be exhausted during the thinking phase.

## [0.1.27] - 2026-04-28

### Performance

- Token counting in `provideTokenCount` now batches all text parts into a single `estimateTokens` call instead of creating a tiktoken encoding per part.
- `debugLog` calls for outgoing requests are now guarded by `OPENCODE_GO_DEBUG` env check, avoiding unnecessary object construction when debug is disabled.

### Refactoring

- Extracted shared streaming state machine (`src/streaming/shared.ts`) to eliminate ~110 lines of duplicate code between OpenAI and Anthropic streaming handlers.
- Tool call buffer management changed from index-based keys to ID-based keys with index→ID mapping for robustness with partial chunks.
- Unified `CancellationError` / `AbortError` handling between OpenAI and Anthropic streaming paths.

## [0.1.26] - 2026-04-28

### Fixed

- Reasoning/thinking content no longer displayed in user-facing chat output. It remains available via debug logging only.

## [0.1.25] - 2026-04-28

### Performance

- Token estimation now reuses a single tiktoken encoding across all messages instead of creating/destroying per message part.
- tiktoken WASM module preloaded during extension activation to eliminate first-request load delay.
- Model lookup changed from O(n) array scan to O(1) Map.

### Quality

- Automatic type coercion for tool arguments: string `"5"` → number `5`, string `"true"` → boolean `true` when schema specifies type.
- Tool name normalization (case-insensitive matching) so `Read_File`/`read_file`/`ReadFile` all match.
- Dedup canonical keys now sort object keys before JSON.stringify, preventing order-dependent false duplicates.
- `run_in_terminal` default value repairs no longer require request context.

### Reliability

- Added 120-second request timeout via `AbortSignal` to prevent indefinite hangs.
- Retry-After header now supports HTTP-date format in addition to integer seconds.
- Improved error messages: 401/403 errors now include the `opencode-go.manage` command name, 400 token limit errors have specific guidance.
- Error messages parse structured JSON error bodies for cleaner details.
- Timeout-error handling added alongside cancellation handling in provider catch block.

### Feature Parity

- Users are notified when a non-vision model auto-switches to a vision fallback model for image analysis.
- Reasoning/thinking content from models (DeepSeek V4, MiniMax) is now displayed to users with a `[Reasoning]` prefix (truncated at 2000 characters).

### UX

- Model picker tooltips now display reasoning effort, vision support, context window size, and API format.

## [0.1.24] - 2026-04-28

### Changed

- Removed startup-time `/models` discovery and now use the bundled `FALLBACK_MODELS` list as the single source of truth for selectable models.
- Unified vision/image analysis requests with the shared chat completion request path, including retries, user-agent propagation, and explicit empty-response errors.
- Stopped fabricating placeholder tool search queries when required arguments are missing; invalid tool calls now surface the missing arguments instead.
- Split the previous monolithic `utils.ts` responsibilities into focused conversion and tokenizer modules.
- Pinned `@types/vscode` to the supported VS Code API baseline and pinned the CI Bun runtime.
- Added VSIX packaging to CI so marketplace packaging regressions are caught before release.

## [0.1.23] - 2026-04-27

### Added

- Added Medium thinking variant for DeepSeek V4 Pro and DeepSeek V4 Flash, matching the full set available in OpenCode Go CLI (Default, Low, Medium, High, Max).

## [0.1.19] - 2026-04-27

### Added

- Added thinking mode variants for DeepSeek V4 Pro and DeepSeek V4 Flash: (Max Thinking), (High Thinking), (Low Thinking).
- Thinking variants appear as separate entries in the model picker, similar to native Copilot Chat models.
- Each variant sends the `reasoning_effort` parameter to the target model.

## [0.1.16] - 2026-04-26

### Changed

- Refactored monolithic provider.ts into focused modules: tool-parser, tool-repair, guidance, streaming/openai, streaming/anthropic.
- Improved token estimation with model-aware tiktoken-based tokenizer (fallback to char-based heuristic).
- Parallelized image analysis with Promise.all for multi-image messages.

### Fixed

- Added debugLog to previously silent error catch blocks across streaming modules.
- Replaced `require()` with ES import for package.json, removed unused imports.
- Tightened TypeScript types, eliminated `no-explicit-any` warnings in source files.

## [0.1.15] - 2026-04-26

### Fixed

- Improved tool grounding for non-DeepSeek models so workspace inspections are less likely to fail on missing `read_file` arguments.
- Added stronger `read_file` argument repair and editor-context fallback handling to reduce empty tool-call crashes.

## [0.1.14] - 2026-04-26

### Fixed

- Improved Kimi / API handling of `HTTP 429 Too Many Requests` by honoring server-provided `Retry-After` headers regardless of absolute length, and increasing chat completion retry limits.
- Automatically repair `grep_search` and `file_search` arguments (`query`, `isRegexp` etc.) before dispatch to VS Code Copilot agent handlers, preventing random crashes when the model hallucinates missing required tool inputs.
- Converted residual `console.warn` usage to `debugLog` to avoid console spam in production paths.

## [0.1.13] - 2026-04-26

### Changed

- Improved DeepSeek V4 Pro / V4 Flash tool-use grounding so workspace and file summaries stay tied to actual tool outputs.
- Routed DeepSeek tool-enabled chats through the OpenAI-compatible chat completions path with explicit automatic tool choice.

### Fixed

- Preserved DeepSeek reasoning-content placeholders for tool-call history to avoid thinking-mode request failures.
- Reduced DeepSeek tool-use roleplay by reinforcing evidence-based guidance for latest-file and workspace claims.

## [0.1.12] - 2026-04-26

### Added

- Added `--json` output mode to the DeepSeek comparison helper so upstream identity checks can be saved directly as machine-readable logs.
- Added a `bun run repro:compare:json` shortcut for the default DeepSeek vs Kimi comparison pair.

## [0.1.11] - 2026-04-26

### Added

- Added side-by-side model comparison support to the DeepSeek reproduction script so the same prompt can be sent to DeepSeek and reference models in one run.

### Changed

- Added a `bun run repro:compare` helper and expanded README troubleshooting guidance for upstream model identity checks.

## [0.1.10] - 2026-04-26

### Changed

- Removed verbose DeepSeek investigation logs from the Anthropic `/messages` path after the streaming fix was validated.
- Added a `bun run repro:deepseek` helper script and README troubleshooting steps to verify directly whether OpenCode Go routes `deepseek-v4-flash` to an unexpected upstream model.

## [0.1.9] - 2026-04-26

### Fixed

- DeepSeek V4 Pro / V4 Flash: accept raw JSON event lines on the `/messages` streaming endpoint in addition to standard `data:` SSE lines. This fixes cases where the model produced a valid response but VS Code showed "Sorry, no response was returned".

## [0.1.8] - 2026-04-26

### Removed

- Removed the **Refresh Models** command (`opencode-go.refreshModels`). OpenCode Go does not provide a `/models` endpoint, so the command always failed. The built-in `FALLBACK_MODELS` list is now the sole source of model information.

## [0.1.7] - 2026-04-26

### Fixed

- DeepSeek V4 Pro / V4 Flash: use OpenAI-format tool definitions (`convertTools`) instead of Anthropic format (`convertToolsToAnthropic`) when calling the `/messages` endpoint. The DeepSeek proxy expects `tools[].function.name` rather than `tools[].name`.

## [0.1.6] - 2026-04-26

### Fixed

- Changed DeepSeek V4 Pro and V4 Flash to use Anthropic Messages API (`/zen/go/v1/messages`) instead of OpenAI format, matching the official OpenCode Go API documentation.
- Improved Refresh Models error message to clarify that OpenCode Go does not provide a models list endpoint.

## [0.1.5] - 2026-04-26

### Fixed

- Set `supportsVision: false` for DeepSeek V4 Pro and V4 Flash (these models do not accept `image_url` input).

## [0.1.2] - 2026-04-24

### Added

- Automated CI with GitHub Actions (lint → compile → test).
- ESLint + Prettier configuration with lint/format scripts.
- Comprehensive test suites for MCP client and tool registration.
- HTTP retry logic with exponential backoff and `Retry-After` header support.

### Changed

- Unified `BASE_URL` and `EXTENSION_VERSION` into `src/constants.ts`.
- Centralized debug logging into `src/output-channel.ts`.
- Pinned `@vscode/vsce` as devDependency for reproducible packaging.

### Fixed

- `fetchWithRetry` now handles HTTP 429/502/503/504 in addition to network errors.
- User-Agent version now matches `package.json` dynamically.

## [0.1.0] - 2026-04-24

### Added

- Initial release.
- Support for 12 OpenCode Go models:
  - GLM-5, GLM-5.1
  - Kimi K2.5, Kimi K2.6 (fixed temperature = 1 per provider requirements)
  - MiMo-V2-Pro, MiMo-V2-Omni, MiMo-V2.5-Pro, MiMo-V2.5
  - MiniMax M2.5, MiniMax M2.7 (via Anthropic Messages API)
  - Qwen3.5 Plus, Qwen3.6 Plus
- OpenAI-compatible streaming chat (`POST /chat/completions`) for most models.
- Anthropic Messages API streaming (`POST /messages`) for MiniMax M2.5 / M2.7.
- Tool calling (function calling) support for all models.
- Vision / image input support:
  - Native vision for Kimi K2.x, MiMo-V2-Omni, MiMo-V2.5-Pro, MiMo-V2.5, Qwen3.x.
  - Automatic routing to `mimo-v2-omni` when a non-vision model receives an image.
  - OCR text-extraction fallback via `OcGoMcpClient` when no vision model is available.
- `opencode_go_analyze_image` Language Model Tool for direct image analysis from the chat UI.
- Secure API key storage via VS Code `SecretStorage` (`opencode-go.apiKey`).
- Commands:
  - **OpenCode Go: Manage OpenCode Go API Key** — set or clear the API key.
  - **OpenCode Go: Refresh Models** — fetch the current model list from the API.
  - **OpenCode Go: Toggle Debug Logging** — write verbose request logs to the Output panel.
  - **OpenCode Go: Open Debug Log** — reveal the Output panel for the extension.
- Dynamic model list refresh on startup; falls back to the built-in `FALLBACK_MODELS` list when the API is unreachable.
- Text-embedded tool call parsing (`<|tool_call_begin|>…<|tool_call_end|>`) for models that embed tool calls in the response text.
- Tool argument repair heuristics for `read_file` and `list_dir` tools (auto-fills `filePath`, `path`, line ranges from context).
