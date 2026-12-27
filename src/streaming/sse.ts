// streaming/sse.ts — shared SSE response body reader
import { STREAM_READ_TIMEOUT_MS } from "../constants";
import { debugLog } from "../output-channel";

/**
 * 1 MB safety cap on the partial-line assembly buffer.
 *
 * The cap applies only to a line that has not terminated yet: complete
 * lines are always delivered, even when the chunk that completes them
 * pushes the buffered total past the cap. Only a still-unterminated
 * remainder larger than the cap is dropped, so one oversized line can
 * never corrupt or swallow the lines that follow it.
 */
export const MAX_SSE_BUFFER_SIZE = 1024 * 1024;

/**
 * Read an SSE response body line by line.
 *
 * Shared by the OpenAI and Anthropic streaming paths.  Handles the per-read
 * timeout (a stalled stream is cancelled so the caller's retry loop can
 * re-establish a new connection), the buffer safety cap, and final-buffer
 * flushing.  Yields raw lines without their line terminator: a CRLF
 * terminator is normalized away (the trailing `\r` is stripped), so a
 * CRLF stream yields exactly the same lines as the equivalent LF stream
 * even when the `\r` and `\n` arrive in different chunks.  Callers are
 * responsible for interpreting `data:` prefixes, `[DONE]` markers, and
 * JSON parsing.
 */
function stripTrailingCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
export async function* readSseLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      // Race reader.read() against a per-read timeout so the generator
      // never hangs indefinitely on a stalled connection.
      let readTimedOut = false;
      const readPromise = reader.read();
      const timeoutId = setTimeout(() => {
        readTimedOut = true;
        reader.cancel().catch(() => {});
      }, STREAM_READ_TIMEOUT_MS);

      const { done, value } = await readPromise;
      clearTimeout(timeoutId);

      if (readTimedOut) {
        debugLog("readSseLines", "Stream read timed out — cancelling");
        return;
      }

      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        yield stripTrailingCarriageReturn(line);
      }

      // The cap guards memory against a single line that never ends.
      // It is checked only after complete lines have been extracted, so
      // a line that completes in the chunk crossing the cap is delivered
      // intact instead of being silently discarded with its beginning.
      if (buffer.length > MAX_SSE_BUFFER_SIZE) {
        debugLog(
          "readSseLines",
          `SSE partial line exceeded ${MAX_SSE_BUFFER_SIZE} bytes (${buffer.length}) — dropping it`,
        );
        buffer = "";
      }
    }

    // Flush decoder internal state and emit any remaining lines
    buffer += decoder.decode();
    for (const line of buffer.split("\n")) {
      yield stripTrailingCarriageReturn(line);
    }
  } finally {
    reader.releaseLock();
  }
}
