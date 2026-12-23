// A TypeScript file as the script the parser bridge parses: types erased
// by tsc's transpile step, module syntax removed, and `"use strict";` on
// top.
//
// Two callers hand the bridge the same text. `lemma check` hands the
// document to `tarski <file.ts>`, which runs it on the evaluator;
// thales's emitter attaches a declaration's closure to its emission, so
// the artifact's AST is what the evaluator would run. It lives here because it is the bridge's input, and one
// function should have one home.

import * as ts from "./ts.js";

/** The `"use strict";` directive `exe` guarantees. */
const STRICT_DIRECTIVE = '"use strict";\n';

/** A leading `"use strict"` the emitted text already carries. */
const ALREADY_STRICT = /^\s*(["'])use strict\1\s*;/;

/** One edit to the emitted text: `[start, end)` becomes `text`. */
type Edit = readonly [start: number, end: number, text: string];

/**
 * Drop the module syntax tsc emits, by cutting it out of the emitted
 * text.
 *
 * `transpileModule` under `module: ESNext` keeps `export` where it found
 * it, and on 7 it takes no transformer that could remove it on the way
 * out. Removing it from the source first is not the same thing: tsc
 * decides from the source whether the file is a module, and appends
 * `export {};` to one that had its module syntax erased. So the emitted
 * JavaScript is parsed once more, only to say where its module syntax
 * stands, and the text between is left exactly as tsc printed it.
 *
 * What goes is what a printer that never saw the node would not have
 * written: a dropped statement takes its own comments and its line with
 * it, and an `export default <expr>` keeps the expression and loses the
 * comments that were the statement's.
 *
 * An `import` declaration is deliberately **left in place**: `exe`
 * resolves no module graph, and the bridge refusing an `ImportDeclaration`
 * by name is a better message than a silently dropped binding.
 */
function stripModuleSyntax(js: string): string {
  const sf = ts.createSourceFile("emitted.js", js, ts.ScriptKind.JS);
  /** Where a statement's leading comments begin, or the statement. */
  const leadingStart = (statement: ts.Statement): number =>
    ts.getLeadingCommentRanges(js, statement.pos)?.[0]?.pos ??
    statement.getStart(sf);
  /** Where a statement's trailing comments end, or the statement. */
  const trailingEnd = (statement: ts.Statement): number =>
    ts.getTrailingCommentRanges(js, statement.end)?.at(-1)?.end ??
    statement.end;

  const edits: Edit[] = [];
  for (const statement of sf.statements) {
    // `export { a }`, `export * from "./x.js"`: no runtime effect here.
    if (ts.isExportDeclaration(statement)) {
      // The last statement takes what follows it too: a comment at the
      // end of the file is printed with the statement before it.
      const end =
        statement === sf.statements.at(-1) ? js.length : trailingEnd(statement);
      edits.push([
        leadingStart(statement),
        js[end] === "\n" ? end + 1 : end,
        "",
      ]);
      continue;
    }
    // `export default <expr>` is the expression, evaluated in place. One
    // that opens with `{` would read as a block where it now stands, so
    // it is parenthesized, as tsc's printer does for a statement.
    if (ts.isExportAssignment(statement)) {
      const { expression } = statement;
      const start = expression.getStart(sf);
      const open = js[start] === "{" ? "(" : "";
      edits.push([leadingStart(statement), start, open]);
      if (open) edits.push([expression.end, expression.end, ")"]);
      edits.push([statement.end, trailingEnd(statement), ""]);
      continue;
    }
    // A function, a class or a variable statement: the declaration
    // without its `export` and `default`, and without a comment that
    // stood between one of them and what follows.
    for (const modifier of statement.getModifiers() ?? []) {
      if (
        modifier.kind === ts.SyntaxKind.ExportKeyword ||
        modifier.kind === ts.SyntaxKind.DefaultKeyword
      ) {
        edits.push([
          modifier.getStart(sf),
          ts.skipTrivia(js, modifier.end),
          "",
        ]);
      }
    }
  }

  let out = js;
  for (const [start, end, text] of edits.reverse()) {
    out = out.slice(0, start) + text + out.slice(end);
  }
  return out;
}

/**
 * A TypeScript file as the script the evaluator runs: types erased by
 * tsc's transpile step, module syntax removed, and `"use strict";` on
 * top.
 *
 * The directive is prepended here rather than left to tsc: under
 * `module: ESNext` tsc emits none for a module even with `alwaysStrict`,
 * and the evaluator's decoder requires the first statement to be that
 * directive — the epic is strict-mode only.
 */
export function stripTypes(source: string, fileName: string): string {
  const { outputText } = ts.compiler().transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
    },
    fileName,
  });
  const script = stripModuleSyntax(outputText);
  return ALREADY_STRICT.test(script) ? script : STRICT_DIRECTIVE + script;
}
