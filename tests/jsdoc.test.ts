import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScript } from "../src/estree.js";
import { stripTypes } from "../src/strip-types.js";

// JSDoc is a comment: the bridge's answer for a source must be its answer
// for the same source without it. TypeScript 7.1 does not hold to that. Its
// parser rewrites a JavaScript file's tree from its JSDoc (a `@type` is a
// type annotation, `@this` a parameter, `@overload` a declaration,
// `@typedef` a statement), and a function under `@type` crashed the bridge
// on it (lakatos-ts/lemma#16). These are what a move off 6.x has to pass
// (lakatos-ts/lemma#6).

const T = "/** @type {typeof g} */";

/** Every form the reparser acts on, by the tag that sets it off. */
const FORMS: Record<string, string> = {
  "@type on a function declaration": `${T}\nfunction f(a) { return 1; }`,
  "@type on a generator declaration": `${T}\nfunction* f(a) { return 1; }`,
  "@type on an async declaration": `${T}\nasync function f(a) { return 1; }`,
  "@type on a function expression": `var f = ${T} function (a) { return 1; };`,
  "@type on a declared function expression": `${T}\nvar f = function (a) { return 1; };`,
  "@type on an arrow with a block": `var f = ${T} (a) => { return 1; };`,
  "@type on a concise arrow": `var f = ${T} (a) => a;`,
  "@type on an async arrow": `var f = ${T} async (a) => a;`,
  "@type on a declared arrow": `${T}\nvar f = (a) => a;`,
  "@type on a class method": `class C {\n  ${T}\n  m(a) { return 1; }\n}`,
  "@type on a generator method": `class C {\n  ${T}\n  *m(a) { return 1; }\n}`,
  "@type on a static method": `class C {\n  ${T}\n  static m(a) { return 1; }\n}`,
  "@type on a class getter": `class C {\n  ${T}\n  get x() { return 1; }\n}`,
  "@type on a class setter": `class C {\n  ${T}\n  set x(v) { }\n}`,
  "@type on a constructor": `class C {\n  ${T}\n  constructor(a) { }\n}`,
  "@type on a class field": `class C {\n  ${T}\n  f = 1;\n}`,
  "@type on an object method": `var o = {\n  ${T}\n  m(a) { return 1; }\n};`,
  "@type on an object getter": `var o = {\n  ${T}\n  get x() { return 1; }\n};`,
  "@type on an object setter": `var o = {\n  ${T}\n  set x(v) { }\n};`,
  "@type on an object property": `var o = {\n  ${T}\n  m: 1\n};`,
  "@type on a variable": `${T}\nvar x = 1;`,
  "@type on a parameter": `function f(${T} a) { return 1; }`,
  "@type on an assignment": `var o = {};\n${T}\no.m = function (a) { return 1; };`,
  "@type as a cast": `var x = /** @type {number} */ (y);`,
  "@satisfies": `var x = /** @satisfies {number} */ (1);`,
  "@returns": `/** @returns {number} */\nfunction f(a) { return 1; }`,
  "@param": `/** @param {number} a */\nfunction f(a) { return 1; }`,
  "@param, optional": `/** @param {number} [a] */\nfunction f(a) { return 1; }`,
  "@param, rest": `/** @param {...number} a */\nfunction f(...a) { return 1; }`,
  "@template on a function": `/** @template T\n * @param {T} a\n * @returns {T} */\nfunction f(a) { return a; }`,
  "@template on a class": `/** @template T */\nclass C { }`,
  "@template on a method": `class C {\n  /** @template T\n   * @param {T} a */\n  m(a) { }\n}`,
  "@this": `/** @this {Window} */\nfunction f(a) { return 1; }`,
  "@typedef": `/** @typedef {number} N */\nvar x = 1;`,
  "@typedef with properties": `/** @typedef {Object} P\n * @property {number} a */\nvar x = 1;`,
  "@typedef in a function body": `function f() {\n  /** @typedef {number} N */\n  return 1;\n}`,
  "@typedef with nothing after it": `var x = 1;\n/** @typedef {number} N */\n`,
  "@callback": `/** @callback Cb\n * @param {number} a */\nvar x = 1;`,
  "@overload on a function": `/** @overload\n * @param {number} a\n * @returns {number} */\nfunction f(a) { return 1; }`,
  "@overload on a method": `class C {\n  /** @overload\n   * @param {number} a\n   * @returns {number} */\n  m(a) { return 1; }\n}`,
  "@import": `/** @import { A } from "./a" */\nvar x = 1;`,
  "@enum": `/** @enum {number} */\nvar E = { a: 1 };`,
  "@extends": `/** @extends {B<number>} */\nclass C extends B { }`,
  "@implements": `/** @implements {I} */\nclass C { }`,
  "@private and @readonly": `class C {\n  /** @private @readonly */\n  f = 1;\n}`,
  "@public on a method": `class C {\n  /** @public */\n  m() { }\n}`,
  "@override": `class C extends B {\n  /** @override */\n  m() { }\n}`,
  "@type on a constructor's assignment": `class C {\n  constructor() {\n    /** @type {number} */\n    this.x = 1;\n  }\n}`,
  "two comments on one declaration": `/** @typedef {number} N */\n${T}\nfunction f(a) { return 1; }`,
};

/** `source` with each JSDoc comment gone. None of the sources above
 * spells one inside a string. */
const bare = (source: string): string =>
  source.replace(/\/\*\*[\s\S]*?\*\//g, "");

describe("JSDoc in a JavaScript file", () => {
  for (const [label, source] of Object.entries(FORMS)) {
    it(`says nothing about the program: ${label}`, () => {
      const program = parseScript(source, "f.js");
      expect(program).toEqual(parseScript(bare(source), "f.js"));
      expect(JSON.stringify(program)).not.toContain("Unsupported");
    });
  }

  // lakatos-ts/lemma#16.
  it("parses a function under a @type tag to a function with its body", () => {
    const program = parseScript(
      "/** @type {typeof g} */\nfunction f(a) { return 1; }\n",
      "f.js",
    );
    expect(program.body).toEqual([
      {
        type: "FunctionDeclaration",
        id: { type: "Identifier", name: "f" },
        params: [{ type: "Identifier", name: "a" }],
        body: {
          type: "BlockStatement",
          body: [
            {
              type: "ReturnStatement",
              argument: { type: "Literal", value: 1, raw: "1" },
            },
          ],
        },
        async: false,
        generator: false,
      },
    ]);
  });

  it("parses test262's harness functions under a @type tag", () => {
    const source = readFileSync(
      new URL("fixtures/jsdoc-type.js", import.meta.url),
      "utf8",
    );
    const program = parseScript(source, "jsdoc-type.js");
    expect(program).toEqual(parseScript(bare(source), "jsdoc-type.js"));
    expect(program.body.map((s) => s.type)).toEqual([
      "VariableDeclaration",
      "FunctionDeclaration",
      "FunctionDeclaration",
    ]);
  });

  // The other thing 7.1 got wrong: its decoder drops a byte order mark
  // from the start of every string, a literal's value included.
  it("keeps a U+FEFF at the start of a string or a template", () => {
    const text = JSON.stringify(
      parseScript('var s = "\\uFEFFabc";\nvar t = `\\uFEFFabc`;', "f.js"),
    );
    expect(text).toContain('"value":"\ufeffabc"');
    expect(text).toContain('"cooked":"\ufeffabc"');
  });

  it("still refuses what the comment's neighbor spells wrongly", () => {
    expect(() =>
      parseScript("/** @type {number} */\nreturn 1;\n", "f.js"),
    ).toThrow(/'return' statement/);
  });

  it("reports a syntax error where the source has it", () => {
    expect(() =>
      parseScript("/** @type {number} */\nvar x = ;\n", "f.js"),
    ).toThrow(/f\.js:2:9/);
  });

  it("leaves a comment that only looks like JSDoc inside a string", () => {
    const source =
      'var s = "/** @type {number} */";\nvar t = `/** @this {A} */`;';
    const text = JSON.stringify(parseScript(source, "f.js"));
    expect(text).toContain('"value":"/** @type {number} */"');
    expect(text).toContain('"cooked":"/** @this {A} */"');
  });
});

describe("a TypeScript module's stripped text", () => {
  it("reads the same with a reparsed tag in a comment tsc kept", () => {
    const source =
      "/** @this {Window} */\nexport function f(a: number): number { return a; }\n" +
      "/** @overload\n * @param {number} a */\nexport function g(a: number) { return a; }\n";
    const js = stripTypes(source, "m.ts");
    expect(js).toContain("@this");
    expect(parseScript(js, "m.js")).toEqual(parseScript(bare(js), "m.js"));
  });
});
