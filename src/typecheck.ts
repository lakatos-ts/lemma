import * as path from "node:path";
import * as ts from "./ts.js";
import { parsedTsconfig } from "./discover.js";

/** One type-check finding. `file` is cwd-relative and absent for
 * project-level diagnostics; `line` is 1-indexed and travels with it. */
export interface TypecheckDiagnostic {
  file?: string;
  line?: number;
  code: number;
  message: string;
}

/** The gate's program, kept so island typing can check the same
 * program with probes written into it: `snapshot` is what holds the
 * program in the compiler, `rootNames` and `options` describe it, and
 * `cwd` locates the cwd-relative file names extraction reports.
 *
 * The snapshot lives in the compiler process until it is disposed, and
 * whoever asked for the check does that once the formulas are typed:
 * see {@link releaseChecked}. */
export interface CheckedProgram {
  program: ts.Program;
  snapshot: ts.Snapshot;
  rootNames: string[];
  options: ts.CompilerOptions;
  cwd: string;
}

/** Let the compiler drop a clean check's program. After this the
 * `CheckedProgram` answers nothing. Safe on a result that has none, and
 * safe to repeat. */
export function releaseChecked(result: TypecheckResult): void {
  if (result.kind === "clean") result.checked?.snapshot.dispose();
}

/** Missing means there is no tsconfig.json, so no options to check under;
 * lakatos refuses to run rather than invent them. Clean carries the
 * program's cwd-relative files so the caller can tell which named files
 * the check never saw. */
export type TypecheckResult =
  | { kind: "missing" }
  | { kind: "clean"; programFiles: string[]; checked?: CheckedProgram }
  | { kind: "failed"; diagnostics: TypecheckDiagnostic[] };

/** Options lakatos requires whatever the project sets. Each protects a
 * model assumption: without strictNullChecks a `number` may hold undefined
 * and the model proves away a NaN; without noImplicitAny an untyped callee
 * flows into a modeled body. The individual flags are forced because tsc
 * lets `strictNullChecks: false` override `strict: true`. */
export const REQUIRED_OPTIONS: ts.CompilerOptions = {
  strict: true,
  strictNullChecks: true,
  noImplicitAny: true,
};

// The version-skew codes discovery already ignores: an option newer than
// the bundled TypeScript cannot make the user's program ill-typed.
export const OPTION_SKEW_ERRORS = new Set([5023, 5024, 5025, 6046]);

/**
 * Type check the program ./tsconfig.json describes, under the user's own
 * compilerOptions with lakatos's required options forced on top.
 * skipLibCheck keeps dependency declarations out of the verdict without
 * weakening checking of the user's code.
 *
 * `tsBuildInfoFile` is accepted and unused. On TypeScript 6 the check
 * read and wrote that build-info file so an unchanged project re-checked
 * cheaply; TypeScript 7's API neither reads nor writes one, and its
 * native checker is what makes a re-check cheap.
 */
export function typecheckProject(
  cwd: string,
  _tsBuildInfoFile?: string,
): TypecheckResult {
  const parsed = parsedTsconfig(cwd);
  if (parsed === undefined) return { kind: "missing" };
  const programFiles = parsed.fileNames.map((f) => path.relative(cwd, f));
  if (parsed.fileNames.length === 0) return { kind: "clean", programFiles };
  const options: ts.CompilerOptions = {
    ...parsed.options,
    ...REQUIRED_OPTIONS,
    noEmit: true,
    skipLibCheck: true,
  };
  const snapshot = ts.compiler().createSnapshot({
    createPrograms: [{ rootFiles: parsed.fileNames, compilerOptions: options }],
  });
  const program = snapshot.getProjects()[0]!.program;
  const errors = ts
    .preEmitDiagnostics(program)
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .filter((d) => !OPTION_SKEW_ERRORS.has(d.code));
  if (errors.length === 0)
    return {
      kind: "clean",
      programFiles,
      checked: { program, snapshot, rootNames: parsed.fileNames, options, cwd },
    };
  snapshot.dispose();
  return { kind: "failed", diagnostics: errors.map((d) => structured(d, cwd)) };
}

function structured(d: ts.Diagnostic, cwd: string): TypecheckDiagnostic {
  const message = ts.flattenDiagnosticMessage(d, " ");
  if (d.fileName === undefined || d.startPosition === undefined)
    return { code: d.code, message };
  return {
    file: path.relative(cwd, d.fileName),
    line: d.startPosition.line + 1,
    code: d.code,
    message,
  };
}
