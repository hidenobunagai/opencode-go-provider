import { MAX_SSE_BUFFER_SIZE, readSseLines } from "../src/streaming/sse";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

async function collect(chunks: string[]): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of readSseLines(streamFromChunks(chunks))) {
    lines.push(line);
  }
  return lines;
}

describe("readSseLines", () => {
  it("yields lines split across chunks", async () => {
    const lines = await collect(["data: hel", "lo\n", "data: wor", "ld\n"]);
    expect(lines).toEqual(["data: hello", "data: world", ""]);
  });

  it("yields multiple lines from one chunk and flushes a final unterminated line", async () => {
    const lines = await collect(["one\ntwo\nthree"]);
    expect(lines).toEqual(["one", "two", "three"]);
  });

  it("normalizes CRLF line endings to the same lines as LF", async () => {
    const lines = await collect(["data: hello\r\n", "data: world\r\n"]);
    expect(lines).toEqual(["data: hello", "data: world", ""]);
  });

  it("normalizes a CRLF terminator split across chunks", async () => {
    // The \r arrives at the end of one chunk and the \n at the start of
    // the next: the \r must stay in the partial-line buffer until the
    // line completes, and then be stripped as part of the terminator.
    const lines = await collect(["data: hel", "lo\r", "\ndata: world\r", "\n"]);
    expect(lines).toEqual(["data: hello", "data: world", ""]);
  });

  it("strips a trailing CR from the final flushed line and preserves interior CRs", async () => {
    const lines = await collect(["one\r\ntwo\rthree\r"]);
    expect(lines).toEqual(["one", "two\rthree"]);
  });

  it("delivers a line that completes in the chunk crossing the buffer cap", async () => {
    // Regression: the old implementation cleared the whole buffer as soon
    // as buffer + chunk exceeded the cap, silently losing the beginning
    // of a line that was about to complete in that very chunk.
    const head = "x".repeat(MAX_SSE_BUFFER_SIZE - 10);
    const tail = "y".repeat(20);
    const lines = await collect([head, `${tail}\nnext\n`]);
    expect(lines[0]).toBe(head + tail);
    expect(lines[1]).toBe("next");
  });

  it("drops an unterminated line past the cap and keeps following lines intact", async () => {
    const oversized = "z".repeat(MAX_SSE_BUFFER_SIZE + 100);
    const lines = await collect([oversized, "data: ok\n"]);
    expect(lines).toEqual(["data: ok", ""]);
  });

  it("keeps complete lines from a chunk that also carries an oversized remainder", async () => {
    const oversized = "z".repeat(MAX_SSE_BUFFER_SIZE + 100);
    const lines = await collect([`first\n${oversized}`, "second\n"]);
    expect(lines).toEqual(["first", "second", ""]);
  });
});
