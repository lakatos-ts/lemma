import { beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.js";
import { parseDocument } from "../src/document.js";
import { ParseError } from "../src/parse-error.js";

// The bridge stubbed to fail: a file of its own, since `vi.mock` covers
// the whole file and every other suite needs the real `parseScript`.
const thrown = vi.hoisted(() => ({ error: undefined as unknown }));

vi.mock("../src/estree.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/estree.js")>()),
  parseScript: () => {
    throw thrown.error;
  },
}));

const fixture = fileURLToPath(
  new URL("fixtures/arithmetic.js", import.meta.url),
);

// What a bug in the bridge looks like from outside it.
const crash = new TypeError(
  "Cannot read properties of undefined (reading 'map')",
);

describe("a crash inside the bridge", () => {
  beforeEach(() => {
    thrown.error = crash;
  });

  it("is not a syntax refusal: parseDocument lets it through", () => {
    expect(() => parseDocument(fixture)).toThrow(crash);
  });

  it("ends the command with no document printed", () => {
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    try {
      expect(() => main(["parse", "--jsonl", fixture])).toThrow(crash);
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it("leaves a ParseError the syntax refusal it was", () => {
    thrown.error = new ParseError("arithmetic.js:1:1: Expression expected.");
    expect(parseDocument(fixture)).toMatchObject({
      outcome: "refused",
      reason: "syntax",
      message: "arithmetic.js:1:1: Expression expected.",
    });
  });
});
