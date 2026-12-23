import { createFileSystemWithLib } from "typescript/fs";
import { describe, expect, it } from "vitest";
import * as ts from "../src/ts.js";

describe("the compiler seam", () => {
  it("parses a fragment into a tree that outlives the compiler's copy", () => {
    const sf = ts.createSourceFile(
      "atom.ts",
      "/** @ensures{p} f(1) === 2 */\nexport function f(a: number) { return a + 1; }\n",
    );
    const fn = sf.statements[0]!;
    expect(ts.isFunctionDeclaration(fn)).toBe(true);
    if (!ts.isFunctionDeclaration(fn)) return;
    expect(fn.name!.getText(sf)).toBe("f");
    expect(fn.name!.parent).toBe(fn);
    expect(ts.getJSDocTags(fn).map((tag) => tag.tagName.text)).toEqual([
      "ensures",
    ]);
    expect(sf.getLineAndCharacterOfPosition(fn.getStart(sf))).toEqual({
      line: 1,
      character: 0,
    });
  });

  it("parses as JavaScript when asked", () => {
    const sf = ts.createSourceFile(
      "s.js",
      '"use strict";\nlet a = 1;\n',
      ts.ScriptKind.JS,
    );
    expect(sf.statements).toHaveLength(2);
    expect(ts.hasSyntaxError(sf)).toBe(false);
  });

  it("visits children through the free forEachChild", () => {
    const sf = ts.createSourceFile("a.ts", "f(a, b);");
    const kinds: ts.SyntaxKind[] = [];
    const walk = (node: ts.Node): void => {
      kinds.push(node.kind);
      ts.forEachChild(node, walk);
    };
    walk(sf);
    expect(kinds.filter((k) => k === ts.SyntaxKind.Identifier)).toHaveLength(3);
  });

  describe("syntax errors", () => {
    const flagged = (text: string, kind?: ts.ScriptKind): boolean =>
      ts.hasSyntaxError(ts.createSourceFile("f.ts", text, kind));

    it("flags a fragment the parser refused", () => {
      expect(flagged("(x +);")).toBe(true);
      expect(flagged("(a b);")).toBe(true);
      expect(flagged("(`${x`);")).toBe(true);
      expect(flagged('"use strict";\nlet = ;\n', ts.ScriptKind.JS)).toBe(true);
    });

    it("does not flag one it accepted", () => {
      expect(flagged("(x + y === y + x);")).toBe(false);
      expect(flagged("(x as number);")).toBe(false);
      // Early errors are not the parser's: `src/early-errors.ts` has them.
      expect(flagged('"use strict";\nbreak;\n', ts.ScriptKind.JS)).toBe(false);
    });

    // Position, code and text are what 6.x's `parseDiagnostics` held.
    it("reports the parser's diagnostics in source order", () => {
      const [first, ...rest] = ts.syntaxErrors("(a b);");
      expect(first).toMatchObject({
        pos: 3,
        code: 1005,
        text: "')' expected.",
      });
      expect(rest).toHaveLength(1);
    });

    it("reports them for a script", () => {
      expect(
        ts.syntaxErrors('"use strict";\nlet = ;\n', ts.ScriptKind.JS),
      ).toMatchObject([{ pos: 20, code: 1109, text: "Expression expected." }]);
      expect(
        ts.syntaxErrors('"use strict";\n`\\unicode`;\n', ts.ScriptKind.JS),
      ).toMatchObject([
        { pos: 17, code: 1125, text: "Hexadecimal digit expected." },
      ]);
    });

    it("reports none for text that parses", () => {
      expect(ts.syntaxErrors("(x + 1);")).toEqual([]);
    });

    // A program says a type annotation has no place in a `.js` file; the
    // parser never did, and on 6.x the bridge heard nothing.
    it("leaves out what only a JavaScript file's program reports", () => {
      const text = '"use strict";\nlet x: number = 1;\n';
      expect(flagged(text, ts.ScriptKind.JS)).toBe(false);
      expect(ts.syntaxErrors(text, ts.ScriptKind.JS)).toEqual([]);
    });
  });

  it("resolves a symbol's declarations to the program's own nodes", () => {
    const file = "/__lemma_test__/m.ts";
    const snapshot = ts.compiler().createSnapshot({
      fileSystem: createFileSystemWithLib([
        [file, "export class C {}\nexport const c = new C();\n"],
      ]),
      createPrograms: [
        { rootFiles: [file], compilerOptions: { strict: true } },
      ],
    });
    try {
      const project = snapshot.getProjects()[0]!;
      const sf = project.program.getSourceFile(file)!;
      const statement = sf.statements[1]!;
      expect(ts.isVariableStatement(statement)).toBe(true);
      if (!ts.isVariableStatement(statement)) return;
      const name = statement.declarationList.declarations[0]!.name;
      const symbol = project.checker.getTypeAtLocation(name).getSymbol()!;
      expect(symbol.name).toBe("C");
      expect(ts.declarationsOf(symbol)).toEqual([sf.statements[0]]);
      expect(ts.declarationsOf(symbol)[0]).toBe(sf.statements[0]);
    } finally {
      snapshot.dispose();
    }
  });

  it("starts the compiler again after it was closed", () => {
    const before = ts.compiler();
    expect(ts.compiler()).toBe(before);
    ts.closeCompiler();
    ts.closeCompiler();
    expect(ts.compiler()).not.toBe(before);
    expect(ts.createSourceFile("a.ts", "1;").statements).toHaveLength(1);
  });
});
