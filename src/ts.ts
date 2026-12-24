// The compiler seam: the one module that imports TypeScript 7.
//
// TypeScript 7 has no single `ts` namespace. Its syntax tree, guards and
// scanner are plain JavaScript in `typescript/ast`; parsing, programs,
// the checker and transpilation are requests to the native compiler,
// which `typescript/sync` runs as a child process. A module that wants
// the compiler writes `import * as ts from "./ts.js"` and finds both
// halves under the names it used on 6.x, with the differences that are
// not renames gathered here as functions.

import {
  type Declaration,
  type Decorator,
  getLeadingCommentRanges,
  getTrailingCommentRanges,
  isDecorator,
  type Node,
  NodeFlags,
  ScriptKind,
  SyntaxKind,
} from "typescript/ast";
import { type SourceFile } from "typescript/ast";
import { createFileSystem } from "typescript/fs";
import {
  API,
  type Diagnostic,
  type Program,
  type Snapshot,
  sortAndDeduplicateDiagnostics,
  type Symbol,
} from "typescript/sync";

export * from "typescript/ast";
export {
  API,
  type Checker,
  type CompilerOptions,
  type Diagnostic,
  DiagnosticCategory,
  flattenDiagnosticMessage,
  ModuleKind,
  type NodeHandle,
  type ParsedCommandLine,
  type Program,
  type Project,
  type RawCompilerOptions,
  type Snapshot,
  type Symbol,
  SymbolFlags,
  type Type,
  TypeFlags,
} from "typescript/sync";

let api: API | undefined;

/**
 * The compiler process, started on first use and shared from then on.
 *
 * Nothing has to close it: an open one does not keep Node alive. A
 * caller that wants the child gone before its own exit calls
 * {@link closeCompiler}.
 */
export function compiler(): API {
  return (api ??= new API());
}

/** Stop the compiler process, if one was started. The next use starts
 * another. */
export function closeCompiler(): void {
  api?.close();
  api = undefined;
}

/**
 * Parse `text` on its own, in no program.
 *
 * The tree is decoded on this side of the wire, so it outlives the
 * compiler's copy, which is released before this returns: a caller holds
 * a `SourceFile` and nothing to dispose.
 *
 * A JavaScript file is parsed as its author wrote it, with its JSDoc
 * read as plain comments: see {@link withoutJSDoc}. Its `text` is then
 * the source with one character of each such comment changed, and every
 * position is where the source has it.
 */
export function createSourceFile(
  fileName: string,
  text: string,
  scriptKind: ScriptKind = ScriptKind.TS,
): SourceFile {
  const sf = parse(fileName, text, scriptKind);
  if (scriptKind !== ScriptKind.JS || !text.includes("/**")) return sf;
  const plain = withoutJSDoc(sf, text);
  return plain === text ? sf : parse(fileName, plain, scriptKind);
}

function parse(
  fileName: string,
  text: string,
  scriptKind: ScriptKind,
): SourceFile {
  const lease = compiler().createSourceFile(fileName, text, { scriptKind });
  lease.dispose();
  return lease.sourceFile;
}

/**
 * `text`, the source of the JavaScript file `sf`, with each JSDoc comment
 * the parser attached to a node made a plain one: its `/**` becomes
 * `/*+`, so nothing moves.
 *
 * On 7 the parser rewrites a JavaScript file's tree from its JSDoc, for
 * the checker's sake: a `@type` is a type annotation, `@this` a
 * parameter, `@overload` a declaration, `@typedef` and `@import`
 * statements, `@private` a modifier, and a `@type` before a parenthesis
 * an `as`. 6.x kept all of it off to the side. None of it is in the
 * program, the parse has no option to leave it out, and 7.1.2 decodes
 * some of it wrongly besides: a function declaration under `@type`
 * answers `.body` with the type (lakatos-ts/lemma#16). So the comments go
 * instead, and the file is parsed again.
 *
 * The comments are found from the tree, not by searching the text: only
 * the parser knows that a `/**` is a comment and not part of a string, a
 * template or a regular expression.
 */
function withoutJSDoc(sf: SourceFile, text: string): string {
  const starts: number[] = [];
  const visit = (node: Node): void => {
    if ((node.flags & NodeFlags.HasJSDoc) !== 0) {
      // A comment on the line its node starts on is a trailing one of
      // whatever came before, to the scanner; the rest are leading.
      for (const range of [
        ...(getTrailingCommentRanges(text, node.pos) ?? []),
        ...(getLeadingCommentRanges(text, node.pos) ?? []),
      ]) {
        // `/**/` is an empty comment, and no JSDoc.
        if (text.startsWith("/**", range.pos) && range.end - range.pos > 4) {
          starts.push(range.pos);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  let plain = text;
  for (const start of starts) {
    plain = `${plain.slice(0, start + 2)}+${plain.slice(start + 3)}`;
  }
  return plain;
}

/** Whether the parser reported anything in `sf`: what an empty
 * `parseDiagnostics` answered on 6.x. */
export function hasSyntaxError(sf: SourceFile): boolean {
  return (sf.flags & NodeFlags.ThisNodeOrAnySubNodesHasError) !== 0;
}

/** Where the fragments {@link syntaxErrors} checks live. Nothing is
 * written there: the directory exists only in the request's filesystem. */
const FRAGMENT_DIR = "/__lemma_fragment__";

/** tsc's "this is only allowed in a TypeScript file" family. A program
 * reports them among a `.js` file's syntactic diagnostics; the parser
 * itself never did, and the bridge reads a stripped file that has none. */
const isJsOnlyDiagnostic = (d: Diagnostic): boolean =>
  d.code >= 8000 && d.code <= 8999;

/**
 * The parser's diagnostics for `text`, in source order: 6.x's
 * `parseDiagnostics`, which a standalone 7 parse keeps only as error
 * flags.
 *
 * It costs a one-file program over an in-memory filesystem, so ask
 * {@link hasSyntaxError} first and come here for the message.
 */
export function syntaxErrors(
  text: string,
  scriptKind: ScriptKind = ScriptKind.TS,
): readonly Diagnostic[] {
  const name = `${FRAGMENT_DIR}/fragment.${scriptKind === ScriptKind.JS ? "js" : "ts"}`;
  const snapshot = compiler().createSnapshot({
    fileSystem: createFileSystem([[name, text]]),
    createPrograms: [
      {
        rootFiles: [name],
        compilerOptions: { noLib: true, noResolve: true, allowJs: true },
      },
    ],
  });
  try {
    const program = snapshot.getProjects()[0]!.program;
    return program
      .getSyntacticDiagnostics(name)
      .filter((d) => !isJsOnlyDiagnostic(d));
  } finally {
    snapshot.dispose();
  }
}

/**
 * Everything a program has to say before it would emit: 6.x's
 * `getPreEmitDiagnostics`, which 7 leaves to its caller to assemble from
 * the per-kind requests.
 */
export function preEmitDiagnostics(program: Program): readonly Diagnostic[] {
  return sortAndDeduplicateDiagnostics([
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getProgramDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getBindDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSemanticDiagnostics(),
  ]);
}

/**
 * Run `body` on `snapshot` as it would be with each of `files` holding
 * the given text instead of its own: what a compiler host that answered
 * for those files did on 6.x. Files not named keep the trees `snapshot`
 * already has, nothing is written, and the snapshot `body` is handed
 * lasts only until it returns.
 */
export function withFileTexts<T>(
  snapshot: Snapshot,
  files: readonly (readonly [fileName: string, text: string])[],
  body: (snapshot: Snapshot) => T,
): T {
  const [first, ...rest] = files;
  if (first === undefined) return body(snapshot);
  let result!: T;
  compiler().runWithTemporaryFileUpdate(
    snapshot,
    first[0],
    first[1],
    (updated) => {
      result = withFileTexts(updated, rest, body);
    },
  );
  return result;
}

/** A symbol's declarations as nodes. On 7 a symbol holds handles, and
 * each resolves to the node of the tree its program already gave out. A
 * handle whose file its project no longer has resolves to nothing and is
 * left out. */
export function declarationsOf(symbol: Symbol): readonly Declaration[] {
  return symbol.declarations
    .map((handle) => handle.resolve())
    .filter((node) => node !== undefined);
}

/** A node's decorators. They are among its `modifiers` on 7, which has
 * no `getDecorators`; `getModifiers` leaves them out, as it did. */
export function getDecorators(node: Node): readonly Decorator[] {
  const modifiers: readonly Node[] =
    (node as { modifiers?: readonly Node[] }).modifiers ?? [];
  return modifiers.filter(isDecorator);
}

/** The proper name of each SyntaxKind: plain reverse lookup can land on a
 * First-/Last- range marker sharing the same value, so pick the first
 * non-marker name per value. Every kind has one. */
const KIND_NAMES = new Map<number, string>();
for (const [name, value] of Object.entries(SyntaxKind)) {
  if (
    typeof value === "number" &&
    !/^(First|Last)[A-Z]/.test(name) &&
    !KIND_NAMES.has(value)
  ) {
    KIND_NAMES.set(value, name);
  }
}

export function kindName(kind: SyntaxKind): string {
  return KIND_NAMES.get(kind)!;
}

/** `ts.forEachChild` as the free function it was on 6.x. */
export function forEachChild<T>(
  node: Node,
  visitor: (node: Node) => T,
): T | undefined {
  return node.forEachChild(visitor);
}
