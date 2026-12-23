// The one error that stops the parser bridge, and how it names a position.

/** A source file that does not parse. */
export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

/** What a source file is asked for here: tsc's own, of either major
 * version, answers it. */
interface Positions {
  getLineAndCharacterOfPosition(position: number): {
    line: number;
    character: number;
  };
}

/** A `ParseError` for `message` at offset `start` of `sf`, spelled
 * `file:line:column: message` with both counted from one. `fileName` is
 * the name the caller gave, which `sf.fileName` is not: tsc normalizes
 * it. */
export function parseErrorAt(
  sf: Positions,
  fileName: string,
  start: number,
  message: string,
): ParseError {
  const { line, character } = sf.getLineAndCharacterOfPosition(start);
  return new ParseError(`${fileName}:${line + 1}:${character + 1}: ${message}`);
}
