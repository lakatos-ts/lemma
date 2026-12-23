// The one error that stops the parser bridge, and how it names a position.

import type ts from "typescript6";

/** A source file that does not parse. */
export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

/** A `ParseError` for `message` at offset `start` of `sf`, spelled
 * `file:line:column: message` with both counted from one. `fileName` is
 * the name the caller gave, which `sf.fileName` is not: tsc normalizes
 * it. */
export function parseErrorAt(
  sf: ts.SourceFile,
  fileName: string,
  start: number,
  message: string,
): ParseError {
  const { line, character } = sf.getLineAndCharacterOfPosition(start);
  return new ParseError(`${fileName}:${line + 1}:${character + 1}: ${message}`);
}
