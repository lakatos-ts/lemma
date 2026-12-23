import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { releaseChecked, typecheckProject } from "../src/typecheck.js";
import { LemmaError } from "../src/errors.js";
import { useTempProject } from "./helpers/temp-project.js";

describe("typecheckProject: no tsconfig.json", () => {
  useTempProject(
    "lemma-tc-none-",
    { "src/a.ts": "export const a: number = 1;\n" },
    { tsconfig: false },
  );

  it("is missing: lakatos will not run without the project's options", () => {
    expect(typecheckProject(process.cwd())).toEqual({ kind: "missing" });
  });
});

describe("typecheckProject: solution-style tsconfig naming no files", () => {
  useTempProject("lemma-tc-solution-", {
    "tsconfig.json": JSON.stringify({
      files: [],
      references: [{ path: "./packages/a" }],
    }),
    "packages/a/tsconfig.json": "{}",
    "packages/a/a.ts": "export const a = 1;\n",
  });

  it("is clean over an empty program, which names no files", () => {
    expect(typecheckProject(process.cwd())).toEqual({
      kind: "clean",
      programFiles: [],
    });
  });
});

describe("typecheckProject: clean project", () => {
  useTempProject("lemma-tc-clean-", {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true },
      include: ["src"],
    }),
    "src/a.ts": "export function id(x: number): number {\n  return x;\n}\n",
  });

  it("reports clean and names the program's files", () => {
    expect(typecheckProject(process.cwd())).toMatchObject({
      kind: "clean",
      programFiles: ["src/a.ts"],
    });
  });

  it("keeps the program it built, for island typing to reuse", () => {
    const r = typecheckProject(process.cwd());
    if (r.kind !== "clean") throw new Error(r.kind);
    expect(r.checked).toBeDefined();
    expect(r.checked!.cwd).toBe(process.cwd());
    expect(r.checked!.rootNames).toEqual([
      path.join(process.cwd(), "src", "a.ts"),
    ]);
    expect(r.checked!.options).toMatchObject({ strict: true, noEmit: true });
    expect(r.checked!.options.incremental).toBeUndefined();
    expect(
      r.checked!.program.getSourceFile(path.join(process.cwd(), "src", "a.ts")),
    ).toBeDefined();
  });

  // The program lives in the compiler process, not in this one, so
  // letting go of it is a call and not the garbage collector's doing.
  it("releases that program when asked, once or twice", () => {
    const r = typecheckProject(process.cwd());
    if (r.kind !== "clean") throw new Error(r.kind);
    const { snapshot } = r.checked!;
    expect(snapshot.isDisposed()).toBe(false);
    releaseChecked(r);
    expect(snapshot.isDisposed()).toBe(true);
    releaseChecked(r);
    expect(snapshot.isDisposed()).toBe(true);
  });

  it("releases nothing where there is no program", () => {
    expect(() => releaseChecked({ kind: "missing" })).not.toThrow();
    expect(() =>
      releaseChecked({ kind: "clean", programFiles: [] }),
    ).not.toThrow();
    expect(() =>
      releaseChecked({ kind: "failed", diagnostics: [] }),
    ).not.toThrow();
  });
});

describe("typecheckProject: the project switches strict off", () => {
  useTempProject("lemma-tc-loose-", {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: false },
      include: ["src"],
    }),
    "src/a.ts":
      "export function f(x: number): number {\n" +
      "  const y: number = undefined;\n" +
      "  return x + y;\n}\n",
  });

  it("checks under lakatos's required options anyway", () => {
    const result = typecheckProject(process.cwd());
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.diagnostics[0]).toMatchObject({
      file: "src/a.ts",
      line: 2,
      code: 2322,
    });
  });
});

describe("typecheckProject: ill-typed body (the issue's repro 1)", () => {
  useTempProject("lemma-tc-badbody-", {
    "tsconfig.json": JSON.stringify({ include: ["src"] }),
    "src/abs.ts":
      "export function abs(x: number): number {\n" +
      '  return "not a number at all";\n' +
      "}\n",
  });

  it("fails with a structured, cwd-relative, 1-indexed diagnostic", () => {
    const result = typecheckProject(process.cwd());
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      file: "src/abs.ts",
      line: 2,
      code: 2322,
    });
    expect(result.diagnostics[0]!.message).toContain("not assignable");
  });
});

describe("typecheckProject: error outside the annotated file", () => {
  useTempProject("lemma-tc-elsewhere-", {
    "tsconfig.json": JSON.stringify({ include: ["src"] }),
    "src/good.ts": "export function id(x: number): number {\n  return x;\n}\n",
    "src/broken.ts": 'export const n: number = "nope";\n',
  });

  it("fails: the checker's unit is the program, not the file", () => {
    const result = typecheckProject(process.cwd());
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.diagnostics.map((d) => d.file)).toEqual(["src/broken.ts"]);
  });
});

describe("typecheckProject: version-skew compiler option", () => {
  useTempProject("lemma-tc-skew-", {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { someFutureFlag: true },
      include: ["src"],
    }),
    "src/a.ts": "export const a: number = 1;\n",
  });

  it("ignores option diagnostics, same as discovery does", () => {
    expect(typecheckProject(process.cwd())).toMatchObject({ kind: "clean" });
  });
});

describe("typecheckProject: an options error that is not version skew", () => {
  useTempProject("lemma-tc-optionerr-", {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { isolatedDeclarations: true },
      include: ["src"],
    }),
    "src/a.ts": "export const a: number = 1;\n",
  });

  it("fails, and the diagnostic carries no file or line", () => {
    const result = typecheckProject(process.cwd());
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toEqual({
      code: 5069,
      message: expect.stringContaining("isolatedDeclarations"),
    });
  });
});

describe("typecheckProject: malformed tsconfig", () => {
  useTempProject("lemma-tc-garbage-", {
    "tsconfig.json": "{ not json",
    "src/a.ts": "export const a = 1;\n",
  });

  it("throws the same LemmaError shape discovery throws", () => {
    expect(() => typecheckProject(process.cwd())).toThrow(LemmaError);
    expect(() => typecheckProject(process.cwd())).toThrow(/^tsconfig\.json:/);
  });
});

describe("typecheckProject: a build-info path", () => {
  useTempProject("lemma-tc-incr-", {
    "tsconfig.json": JSON.stringify({ include: ["src"] }),
    "src/a.ts": "export function id(x: number): number {\n  return x;\n}\n",
  });

  it(
    // TypeScript 7's API keeps no build info on disk. The path is still
    // taken, so a caller that passes one keeps working, and every check
    // is a fresh one.
    "writes nothing there and stays correct across edits",
    // Three full program constructions, each parsing the default lib
    // declarations: the default budget does not fit them on an instrumented
    // CI runner, where every pass costs several times what it does locally.
    { timeout: 60_000 },
    () => {
      const info = path.resolve(".lakatos", "typecheck.tsbuildinfo");
      expect(typecheckProject(process.cwd(), info)).toMatchObject({
        kind: "clean",
      });
      expect(fs.existsSync(info)).toBe(false);
      fs.writeFileSync("src/a.ts", 'export const a: number = "no";\n');
      const second = typecheckProject(process.cwd(), info);
      expect(second.kind).toBe("failed");
      fs.writeFileSync(
        "src/a.ts",
        "export function id(x: number): number {\n  return x;\n}\n",
      );
      expect(typecheckProject(process.cwd(), info)).toMatchObject({
        kind: "clean",
      });
    },
  );
});
