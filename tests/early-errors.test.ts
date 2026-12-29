import { describe, expect, it } from "vitest";
import { ParseError, parseScript } from "../src/estree.js";
import { stripTypes } from "../src/strip-types.js";

/** The error `source` is refused with, or `null` when it parses. */
function refusal(source: string): string | null {
  try {
    parseScript(source, "early.js");
  } catch (e) {
    if (e instanceof ParseError) return e.message;
    throw e;
  }
  return null;
}

const NEW_TARGET = /'new\.target' is only allowed/;
const SUPER_CALL = /'super\(\)' is only allowed/;
const SUPER_PROPERTY = /'super' property access is only allowed/;

describe("early errors: test262's global-code negatives", () => {
  // The bodies of the six parse-phase negatives under
  // `test/language/global-code`, after the `$DONOTEVALUATE();` each opens
  // with.
  it.each([
    ["new.target.js", "new.target;\n", NEW_TARGET],
    ["new.target-arrow.js", "() => {\n  new.target;\n};\n", NEW_TARGET],
    ["super-call.js", "super();\n", SUPER_CALL],
    ["super-call-arrow.js", "() => {\n  super();\n};\n", SUPER_CALL],
    ["super-prop.js", "super.property;\n", SUPER_PROPERTY],
    ["super-prop-arrow.js", "() => {\n  super.property;\n};\n", SUPER_PROPERTY],
  ])("%s", (_name, body, message) => {
    expect(refusal(`$DONOTEVALUATE();\n\n${body}`)).toMatch(message);
  });

  it("names the position of the construct", () => {
    expect(refusal('"use strict";\nf(() => new.target);\n')).toMatch(
      /^early\.js:2:9: /,
    );
    expect(refusal("\n  super.x;\n")).toMatch(/^early\.js:2:3: /);
  });

  it("names the file as the caller gave it", () => {
    expect(() => parseScript("super();", "./dir/early.js")).toThrow(
      /^\.\/dir\/early\.js:1:1: /,
    );
  });

  it("reports the first offender in source order", () => {
    expect(refusal("super.x;\nnew.target;\n")).toMatch(SUPER_PROPERTY);
  });

  it("leaves the parser's own diagnostic first", () => {
    expect(refusal("new.target;\nlet = ;\n")).toMatch(/^early\.js:2:/);
  });
});

describe("early errors: `new.target`", () => {
  it.each([
    ["a function declaration", "function f() { new.target; }"],
    ["a function expression", "(function () { new.target; });"],
    ["a parameter default", "function f(a = new.target) {}"],
    ["a generator", "function* g() { yield new.target; }"],
    ["a class method", "class C { m() { new.target; } }"],
    ["a static method", "class C { static m() { new.target; } }"],
    ["an object-literal method", "({ m() { new.target; } });"],
    ["a getter", "({ get x() { return new.target; } });"],
    ["a setter", "class C { set x(v) { new.target; } }"],
    ["a constructor", "class C { constructor() { new.target; } }"],
    ["a field initializer", "class C { x = new.target; }"],
    ["a static block", "class C { static { new.target; } }"],
    ["an arrow in a function", "function f() { return () => new.target; }"],
    ["an arrow in a method", "class C { m() { () => () => new.target; } }"],
    [
      "an arrow in a constructor",
      "class C { constructor() { () => new.target; } }",
    ],
    ["an arrow in a field initializer", "class C { x = () => new.target; }"],
  ])("is allowed in %s", (_where, source) => {
    expect(refusal(source)).toBeNull();
  });

  it.each([
    ["a block at the top level", "{ new.target; }"],
    ["an arrow's parameter default", "(a = new.target) => a;"],
    ["a class's `extends` expression", "class C extends new.target {}"],
    ["a computed method key", "class C { [new.target]() {} }"],
    ["a computed field key", "class C { [new.target] = 1; }"],
    ["a computed object-literal key", "({ [new.target]() {} });"],
    ["a property value", "({ x: new.target });"],
  ])("is refused in %s", (_where, source) => {
    expect(refusal(source)).toMatch(NEW_TARGET);
  });

  it("is allowed in a computed key inside a function", () => {
    expect(
      refusal("function f() { class C { [new.target]() {} } }"),
    ).toBeNull();
  });
});

describe("early errors: `super()`", () => {
  it.each([
    [
      "a derived constructor",
      "class C extends B { constructor() { super(); } }",
    ],
    [
      "a derived constructor's parameter default",
      "class C extends B { constructor(a = super()) {} }",
    ],
    [
      "an arrow in a derived constructor",
      "class C extends B { constructor() { (() => super())(); } }",
    ],
    [
      "a derived class expression's constructor",
      "(class extends B { constructor() { super(1, 2); } });",
    ],
    [
      "a computed key inside a derived constructor",
      "class C extends B { constructor() { class D { [super()]() {} } } }",
    ],
  ])("is allowed in %s", (_where, source) => {
    expect(refusal(source)).toBeNull();
  });

  it.each([
    [
      "a constructor with no `extends`",
      "class C { constructor() { super(); } }",
    ],
    ["a method of a derived class", "class C extends B { m() { super(); } }"],
    [
      "a static method named `constructor`",
      "class C extends B { static constructor() { super(); } }",
    ],
    [
      "a static method named by the string `constructor`",
      'class C extends B { static "constructor"() { super(); } }',
    ],
    ["a field initializer", "class C extends B { x = super(); }"],
    ["a static block", "class C extends B { static { super(); } }"],
    ["an object-literal method", "({ m() { super(); } });"],
    ["a function declaration", "function f() { super(); }"],
    [
      "a function nested in a derived constructor",
      "class C extends B { constructor() { function f() { super(); } } }",
    ],
    [
      "a method nested in a derived constructor",
      "class C extends B { constructor() { ({ m() { super(); } }); } }",
    ],
    [
      "a nested class's constructor with no `extends`",
      "class C extends B { constructor() { class D { constructor() { super(); } } } }",
    ],
    ["a computed key at the top level", "class C extends B { [super()]() {} }"],
    ["a class's `extends` expression", "class C extends super() {}"],
  ])("is refused in %s", (_where, source) => {
    expect(refusal(source)).toMatch(SUPER_CALL);
  });
});

describe("early errors: `super.x`", () => {
  it.each([
    ["a class method", "class C { m() { super.x; } }"],
    ["a static method", "class C { static m() { super.x; } }"],
    ["an object-literal method", "({ m() { super.x; } });"],
    ["a getter", "class C { get x() { return super.x; } }"],
    ["a setter", "({ set x(v) { super.x = v; } });"],
    [
      "a constructor with no `extends`",
      "class C { constructor() { super.x; } }",
    ],
    [
      "a derived constructor",
      "class C extends B { constructor() { super(); super.x; } }",
    ],
    ["a field initializer", "class C { x = super.x; }"],
    ["a static block", "class C { static { super.x; } }"],
    ["an arrow in a method", "class C { m() { return () => super.x; } }"],
    ["an arrow in a field initializer", "class C { x = () => super.x; }"],
    ["an arrow in a static block", "class C { static { (() => super.x)(); } }"],
    ["a method call", "class C { m() { super.m(); } }"],
    ["an element access", "class C { m() { super['x']; } }"],
    ["a method's parameter default", "class C { m(a = super.x) {} }"],
  ])("is allowed in %s", (_where, source) => {
    expect(refusal(source)).toBeNull();
  });

  it.each([
    ["a function declaration", "function f() { super.x; }"],
    ["a `function`-valued property", "({ f: function () { super.x; } });"],
    ["an arrow-valued property", "({ f: () => super.x });"],
    [
      "a function nested in a method",
      "class C { m() { function f() { super.x; } } }",
    ],
    ["a computed key at the top level", "class C { [super.x]() {} }"],
    ["a class's `extends` expression", "class C extends super.x {}"],
    ["an element access at the top level", "super['x'];"],
    ["a method call at the top level", "super.m();"],
  ])("is refused in %s", (_where, source) => {
    expect(refusal(source)).toMatch(SUPER_PROPERTY);
  });
});

describe("early errors: what the lowering refuses", () => {
  // The lowering replaces a construct outside the slice with `Unsupported`
  // and does not look inside it. A syntax error inside one still is one.
  it("finds an offender inside an `Unsupported` subtree", () => {
    expect(refusal("a?.[super.x];")).toMatch(SUPER_PROPERTY);
    expect(refusal("a?.(new.target);")).toMatch(NEW_TARGET);
  });
});

const RETURN = /'return' statement can only be used within a function body/;
const BREAK =
  /'break' statement can only be used within an enclosing iteration or switch statement/;
const CONTINUE =
  /'continue' statement can only be used within an enclosing iteration statement/;
const BREAK_LABEL =
  /'break' statement can only jump to a label of an enclosing statement/;
const CONTINUE_LABEL =
  /'continue' statement can only jump to a label of an enclosing iteration statement/;
const DUPLICATE_LABEL = /Duplicate label 'a'/;

describe("early errors: `return`", () => {
  it("refuses test262's global-code/return.js", () => {
    expect(refusal("$DONOTEVALUATE();\n\nreturn;\n")).toMatch(RETURN);
  });

  it.each([
    ["a function declaration", "function f() { return 1; }"],
    ["a function expression", "(function () { return; });"],
    ["an arrow's block body", "() => { return 1; };"],
    ["a method", "class C { m() { return 1; } }"],
    ["an accessor", "({ get x() { return 1; } });"],
    ["a constructor", "class C { constructor() { return; } }"],
    ["a block in a function", "function f() { if (a) { return; } }"],
    ["a loop in a function", "function f() { for (;;) { return; } }"],
    ["a labeled statement in a function", "function f() { a: return; }"],
    [
      "a function in a static block",
      "class C { static { (() => { return; })(); } }",
    ],
  ])("is allowed in %s", (_where, source) => {
    expect(refusal(source)).toBeNull();
  });

  it.each([
    ["a block at the top level", "{ return; }"],
    ["a loop at the top level", "while (a) { return; }"],
    ["a `try` at the top level", "try { return; } catch {}"],
    ["a static block", "class C { static { return; } }"],
    [
      "a static block inside a function",
      "function f() { class C { static { return; } } }",
    ],
  ])("is refused in %s", (_where, source) => {
    expect(refusal(source)).toMatch(RETURN);
  });
});

describe("early errors: `break` and `continue` with no label", () => {
  it.each([
    ["`break` in a `while`", "while (a) { break; }"],
    ["`break` in a `do`", "do { break; } while (a);"],
    ["`break` in a `for`", "for (;;) break;"],
    ["`break` in a `for`-`in`", "for (const k in o) { break; }"],
    ["`break` in a `for`-`of`", "for (const v of o) { break; }"],
    ["`break` in a `switch`", "switch (a) { case 1: break; }"],
    ["`break` in a block in a loop", "while (a) { if (b) { break; } }"],
    ["`continue` in a `while`", "while (a) { continue; }"],
    ["`continue` in a `for`", "for (;;) { if (a) continue; }"],
    [
      "`continue` in a `switch` in a loop",
      "while (a) { switch (b) { case 1: continue; } }",
    ],
    [
      "`continue` in a `try` in a loop",
      "while (a) { try { continue; } catch {} }",
    ],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it.each([
    ["`break` at the top level", "break;", BREAK],
    ["`break` in a block", "{ break; }", BREAK],
    ["`break` in an `if`", "if (a) break;", BREAK],
    ["`break` in a function", "function f() { break; }", BREAK],
    [
      "`break` in a function in a loop",
      "while (a) { function f() { break; } }",
      BREAK,
    ],
    ["`break` in an arrow in a loop", "while (a) { () => { break; }; }", BREAK],
    [
      "`break` in a method in a `switch`",
      "switch (a) { case 1: ({ m() { break; } }); }",
      BREAK,
    ],
    [
      "`break` in a static block in a loop",
      "while (a) { class C { static { break; } } }",
      BREAK,
    ],
    ["`break` under a label that is not a loop", "a: { break; }", BREAK],
    ["`continue` at the top level", "continue;", CONTINUE],
    ["`continue` in a `switch`", "switch (a) { case 1: continue; }", CONTINUE],
    [
      "`continue` in a function in a loop",
      "while (a) { function f() { continue; } }",
      CONTINUE,
    ],
    [
      "`continue` in an arrow in a loop",
      "for (;;) { () => { continue; }; }",
      CONTINUE,
    ],
  ])("refuses %s", (_what, source, message) => {
    expect(refusal(source)).toMatch(message);
  });
});

describe("early errors: labels", () => {
  it.each([
    ["`break` to a labeled block", "a: { break a; }"],
    ["`break` to a labeled loop", "a: while (b) { break a; }"],
    ["`break` to an outer label", "a: { b: { break a; } }"],
    ["`break` to a labeled `if`", "a: if (b) break a;"],
    ["`continue` to a labeled loop", "a: while (b) { continue a; }"],
    [
      "`continue` to an outer labeled loop",
      "a: for (;;) { for (;;) { continue a; } }",
    ],
    [
      "`continue` to a loop under two labels",
      "a: b: while (c) { continue a; }",
    ],
    [
      "`continue` to a labeled loop from a `switch`",
      "a: while (b) { switch (c) { case 1: continue a; } }",
    ],
    ["one label on two siblings", "a: { } a: { }"],
    [
      "a label reused inside a function",
      "a: { function f() { a: { break a; } } }",
    ],
    ["a label named as a property is", "a: { o.a; break a; }"],
  ])("allow %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it.each([
    ["`break` to a label nowhere", "break a;", BREAK_LABEL],
    [
      "`break` to a label nowhere, in a loop",
      "while (b) { break a; }",
      BREAK_LABEL,
    ],
    ["`break` to a sibling's label", "a: { } b: { break a; }", BREAK_LABEL],
    [
      "`break` to a label across a function",
      "a: { function f() { break a; } }",
      BREAK_LABEL,
    ],
    [
      "`break` to a label across an arrow",
      "a: while (b) { () => { break a; }; }",
      BREAK_LABEL,
    ],
    [
      "`break` to a label across a static block",
      "a: { class C { static { break a; } } }",
      BREAK_LABEL,
    ],
    [
      "`continue` to a label nowhere",
      "while (b) { continue a; }",
      CONTINUE_LABEL,
    ],
    [
      "`continue` to a labeled block",
      "a: { while (b) { continue a; } }",
      CONTINUE_LABEL,
    ],
    [
      "`continue` to a label across a function",
      "a: while (b) { function f() { while (c) { continue a; } } }",
      CONTINUE_LABEL,
    ],
    ["a label inside itself", "a: a: ;", DUPLICATE_LABEL],
    ["a label nested in its own body", "a: { b: { a: ; } }", DUPLICATE_LABEL],
  ])("refuse %s", (_what, source, message) => {
    expect(refusal(source)).toMatch(message);
  });

  it("names the position of the jump", () => {
    expect(refusal("a: {\n  break b;\n}\n")).toMatch(/^early\.js:2:3: /);
  });
});

describe("early errors: module syntax in a script", () => {
  const IMPORT = /An 'import' declaration can only be used in a module/;
  const EXPORT = /An 'export' declaration can only be used in a module/;
  /** As `refusal`, for a script its author wrote. */
  function authored(source: string): string | null {
    try {
      parseScript(source, "early.js", { moduleSyntax: "refused" });
    } catch (e) {
      if (e instanceof ParseError) return e.message;
      throw e;
    }
    return null;
  }

  it.each([
    ["global-code/import.js", "import v from './import.js';\n", IMPORT],
    ["global-code/export.js", "export default null;\n", EXPORT],
    ["a named import", "import { a } from './a.js';", IMPORT],
    ["a namespace import", "import * as a from './a.js';", IMPORT],
    ["a bare import", "import './a.js';", IMPORT],
    ["an exported function", "export function f() {}", EXPORT],
    ["an exported default function", "export default function () {}", EXPORT],
    ["an exported class", "export class C {}", EXPORT],
    ["an exported variable", "export const a = 1;", EXPORT],
    ["an export list", "const a = 1;\nexport { a };", EXPORT],
    ["a re-export", "export * from './a.js';", EXPORT],
  ])("refuses %s", (_name, body, message) => {
    expect(authored(`$DONOTEVALUATE();\n\n${body}`)).toMatch(message);
  });

  it("allows what only looks like it", () => {
    expect(authored("import('./a.js');")).toBeNull();
    expect(
      authored("o.import; o.export; ({ import: 1, export: 2 });"),
    ).toBeNull();
  });

  // `stripTypes` removes a module's `export` and leaves its `import` for
  // the lowering to name, so stripped text is not held to a script's rule.
  it("is left to the lowering unless the caller asks", () => {
    expect(refusal("import v from './import.js';\n")).toBeNull();
    expect(
      parseScript("import v from './a.js';\nv;", "early.js").body[0],
    ).toMatchObject({ type: "Unsupported" });
  });
});

const PRIVATE_NAME = /Private name '#[a-z]+' is not declared/;

describe("early errors: test262's private-name negatives", () => {
  // The bodies of the four `invalid-private-names-*` negatives under
  // `test/language/global-code`, after the `$DONOTEVALUATE();` each opens
  // with.
  it.each([
    ["call-expression-bad-reference.js", "(() => {})().#x\n"],
    ["call-expression-this.js", "(() => this)().#x\n"],
    ["member-expression-bad-reference.js", "something.#x\n"],
    ["member-expression-this.js", "this.#x\n"],
  ])("invalid-private-names-%s", (_name, body) => {
    expect(refusal(`$DONOTEVALUATE();\n\n${body}`)).toMatch(
      /Private name '#x' is not declared in an enclosing class\./,
    );
  });
});

describe("early errors: a private name", () => {
  it.each([
    ["an `in` check in global code", "#x in o;"],
    ["a function in global code", "function f(o) { return o.#x; }"],
    ["a name the class does not declare", "class C { #x; m() { this.#y; } }"],
    [
      "an `in` check for a name the class does not declare",
      "class C { #x; m(o) { return #y in o; } }",
    ],
    ["a class that declares none", "class C { m() { this.#x; } }"],
    ["the `extends` expression", "class C extends f(o.#x) { #x; }"],
    ["a sibling class's name", "class C { #x; }\nclass D { m() { this.#x; } }"],
    [
      "an inner class's name in the outer one",
      "class C { m(o) { o.#x; class D { #x; } } }",
    ],
    ["after the class", "class C { #x; }\no.#x;"],
    ["an object literal's method", "({ m() { return this.#x; } });"],
    ["an assignment target", "o.#x = 1;"],
    ["a call", "o.#x();"],
  ])("is refused in %s", (_where, source) => {
    expect(refusal(source)).toMatch(PRIVATE_NAME);
  });

  it.each([
    ["a method", "class C { #x; m(o) { this.#x; o.#x; return #x in o; } }"],
    ["a getter", "class C { #x; get p() { return this.#x; } }"],
    ["a setter", "class C { #x; set p(v) { this.#x = v; } }"],
    ["a constructor", "class C { #x; constructor() { this.#x = 1; } }"],
    ["a field initializer", "class C { #x = 1; y = this.#x; }"],
    ["a static block", "class C { static #x; static { C.#x = 1; } }"],
    ["a computed key", "class C { #x; [o.#x] = 1; }"],
    ["a parameter default", "class C { #x; m(o, v = o.#x) {} }"],
    [
      "a nested function",
      "class C { #x; m() { return function (o) { return o.#x; }; } }",
    ],
    ["a nested arrow", "class C { #x; m() { return (o) => #x in o; } }"],
    [
      "an object literal's method inside the class",
      "class C { #x; m() { return { n(o) { return o.#x; } }; } }",
    ],
    ["a class expression", "(class { #x; m() { return this.#x; } });"],
  ])("is allowed in %s of a class that declares it", (_where, source) => {
    expect(refusal(source)).toBeNull();
  });

  it.each([
    ["a method", "class C { #m() {} n() { this.#m(); } }"],
    ["a getter", "class C { get #p() { return 1; } n() { return this.#p; } }"],
    ["a setter", "class C { set #p(v) {} n() { this.#p = 1; } }"],
    ["a static field", "class C { static #x; static n() { return C.#x; } }"],
    ["a static method", "class C { static #m() {} n() { C.#m(); } }"],
  ])("is declared by %s", (_member, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("may be used before the member that declares it", () => {
    expect(refusal("class C { m() { return this.#x; } #x; }")).toBeNull();
  });

  it("is an outer class's to an inner class", () => {
    expect(
      refusal("class C { #x; m() { class D { n(o) { return o.#x; } } } }"),
    ).toBeNull();
    expect(
      refusal("class C { #x; m() { return class extends f(this.#x) {}; } }"),
    ).toBeNull();
    expect(
      refusal("class C { #x; m() { class D { #y; n(o) { o.#x; o.#y; } } } }"),
    ).toBeNull();
  });

  it("names the position of the name, not of the expression", () => {
    expect(refusal("something.#x;")).toMatch(/^early\.js:1:11: /);
    expect(refusal("class C {\n  m(o) {\n    return #y in o;\n  }\n}")).toMatch(
      /^early\.js:3:12: /,
    );
  });

  it("names the name", () => {
    expect(refusal("class C { #x; m() { this.#other; } }")).toMatch(
      /Private name '#other' is not declared in an enclosing class\./,
    );
  });

  it("is found inside an `Unsupported` subtree", () => {
    expect(refusal("a?.[o.#x];")).toMatch(PRIVATE_NAME);
  });
});

const DUPLICATE_PRIVATE = /Duplicate identifier '#x'\./;
const STATIC_AND_INSTANCE =
  /Duplicate identifier '#x'\. Static and instance elements cannot share the same private name\./;

describe("early errors: a private name declared twice", () => {
  it.each([
    ["two fields", "class C { #x; #x; }"],
    ["a field and a method", "class C { #x; #x() {} }"],
    ["a method and a field", "class C { #x() {} #x; }"],
    ["two methods", "class C { #x() {} #x() {} }"],
    ["two getters", "class C { get #x() {} get #x() {} }"],
    ["two setters", "class C { set #x(v) {} set #x(v) {} }"],
    ["a field and a getter", "class C { #x; get #x() {} }"],
    ["a setter and a method", "class C { set #x(v) {} #x() {} }"],
    [
      "a getter, a setter, and a field",
      "class C { get #x() {} set #x(v) {} #x; }",
    ],
    [
      "a getter, a setter, and a getter",
      "class C { get #x() {} set #x(v) {} get #x() {} }",
    ],
    ["two static fields", "class C { static #x; static #x; }"],
    ["a class expression", "(class { #x; #x; });"],
  ])("refuses %s", (_what, source) => {
    expect(refusal(source)).toMatch(DUPLICATE_PRIVATE);
    expect(refusal(source)).not.toMatch(STATIC_AND_INSTANCE);
  });

  it.each([
    ["a field and a static field", "class C { #x; static #x; }"],
    ["a static method and a method", "class C { static #x() {} #x() {} }"],
    [
      "a static getter and an instance setter",
      "class C { static get #x() {} set #x(v) {} }",
    ],
    [
      "a getter and a static setter",
      "class C { get #x() {} static set #x(v) {} }",
    ],
  ])("refuses %s", (_what, source) => {
    expect(refusal(source)).toMatch(STATIC_AND_INSTANCE);
  });

  it.each([
    ["a getter and a setter", "class C { get #x() {} set #x(v) {} }"],
    ["a setter and a getter", "class C { set #x(v) {} get #x() {} }"],
    [
      "a static getter and a static setter",
      "class C { static get #x() {} static set #x(v) {} }",
    ],
    [
      "a pair with another member between",
      "class C { get #x() {} #y; set #x(v) {} }",
    ],
    ["two names", "class C { #x; #y; }"],
    [
      "an inner class redeclaring an outer name",
      "class C { #x; m() { class D { #x; } } }",
    ],
    ["two classes declaring one name", "class C { #x; }\nclass D { #x; }"],
    ["a public member of the same spelling", "class C { #x; x; x; }"],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("names the position of the second declaration", () => {
    expect(refusal("class C {\n  #x;\n  static #x;\n}")).toMatch(
      /^early\.js:3:10: /,
    );
  });

  it("reports the first offender in source order", () => {
    expect(refusal("class C { m() { super(); } #x; #x; }")).toMatch(SUPER_CALL);
    expect(refusal("class C { #x; #x; m() { super(); } }")).toMatch(
      DUPLICATE_PRIVATE,
    );
  });
});

const DELETE_PRIVATE =
  /The operand of a 'delete' operator cannot be a private identifier\./;

describe("early errors: `delete` of a private member", () => {
  it.each([
    ["`this`'s", "class C { #x; m() { delete this.#x; } }"],
    ["another object's", "class C { #x; m(o) { delete o.#x; } }"],
    ["one in parentheses", "class C { #x; m() { delete (this.#x); } }"],
    ["one in two pairs", "class C { #x; m(o) { delete ((o.#x)); } }"],
    ["a static one", "class C { static #x; static m() { delete C.#x; } }"],
    ["a method", "class C { #m() {} n() { delete this.#m; } }"],
    [
      "one in a nested arrow",
      "class C { #x; m() { return (o) => delete o.#x; } }",
    ],
    ["one in a field initializer", "class C { #x; y = delete this.#x; }"],
    ["one of a longer chain", "class C { #x; m(o) { delete o.p.#x; } }"],
  ])("refuses %s", (_what, source) => {
    expect(refusal(source)).toMatch(DELETE_PRIVATE);
  });

  it.each([
    ["a public member", "class C { #x; m() { delete this.x; } }"],
    ["a string key", 'class C { #x; m() { delete this["#x"]; } }'],
    [
      "a member of a private member",
      "class C { #x; m() { delete this.#x.y; } }",
    ],
    [
      "an element of a private member",
      "class C { #x; m() { delete this.#x[0]; } }",
    ],
    ["a comma expression", "class C { #x; m() { delete (0, this.#x); } }"],
    [
      "a call of a private method",
      "class C { #m() {} n() { delete this.#m(); } }",
    ],
    ["an `in` check", "class C { #x; m(o) { delete (#x in o); } }"],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("names the position of the member, inside any parentheses", () => {
    expect(refusal("class C { #x; m() { delete this.#x; } }")).toMatch(
      /^early\.js:1:28: /,
    );
    expect(
      refusal("class C {\n  #x;\n  m(o) {\n    delete ((o.#x));\n  }\n}"),
    ).toMatch(/^early\.js:4:14: /);
  });

  it("is reported ahead of a name no class declares", () => {
    expect(refusal("class C { m() { delete this.#x; } }")).toMatch(
      DELETE_PRIVATE,
    );
    expect(refusal("delete o.#x;")).toMatch(DELETE_PRIVATE);
  });

  it("is found inside an `Unsupported` subtree", () => {
    expect(refusal("class C { #x; m(a, o) { a?.[delete o.#x]; } }")).toMatch(
      DELETE_PRIVATE,
    );
  });
});

const RESERVED_CONSTRUCTOR = /'#constructor' is a reserved word\./;

describe("early errors: a member named `#constructor`", () => {
  it.each([
    ["a field", "class C { #constructor; }"],
    ["a field with an initializer", "class C { #constructor = 1; }"],
    ["a method", "class C { #constructor() {} }"],
    ["a generator method", "class C { *#constructor() {} }"],
    ["an async method", "class C { async #constructor() {} }"],
    ["a getter", "class C { get #constructor() { return 1; } }"],
    ["a setter", "class C { set #constructor(v) {} }"],
    ["an `accessor` field", "class C { accessor #constructor; }"],
    ["a static field", "class C { static #constructor; }"],
    ["a static method", "class C { static #constructor() {} }"],
    ["a static getter", "class C { static get #constructor() { return 1; } }"],
    ["a static setter", "class C { static set #constructor(v) {} }"],
    ["a static `accessor` field", "class C { static accessor #constructor; }"],
    ["a class expression's field", "(class { #constructor; });"],
    ["an inner class's field", "class C { m() { class D { #constructor; } } }"],
  ])("refuses %s", (_what, source) => {
    expect(refusal(source)).toMatch(RESERVED_CONSTRUCTOR);
  });

  it.each([
    ["a constructor", "class C { constructor() {} }"],
    ["a use of `constructor`", "class C { m() { return this.constructor; } }"],
    ["an object literal's `constructor`", "({ constructor: 1 });"],
    ["a string key", 'class C { "#constructor"; }'],
    ["a string-keyed method", 'class C { "#constructor"() {} }'],
    ["a computed key", 'class C { ["#constructor"]() {} }'],
    ["a longer private name", "class C { #constructors; #constructor2; }"],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("names the position of the name", () => {
    expect(refusal("class C {\n  static get #constructor() {}\n}")).toMatch(
      /^early\.js:2:14: /,
    );
  });

  it("reports the declaration, not a use before it", () => {
    expect(
      refusal(
        "class C {\n  m() { return this.#constructor; }\n  #constructor;\n}",
      ),
    ).toMatch(/^early\.js:3:3: .*'#constructor' is a reserved word\./);
  });

  it("is reported ahead of a second declaration", () => {
    expect(refusal("class C { #constructor; #constructor; }")).toMatch(
      /^early\.js:1:11: .*'#constructor' is a reserved word\./,
    );
  });
});

const CONSTRUCTOR_FIELD = /Classes may not have a field named 'constructor'\./;

describe("early errors: a field named `constructor`", () => {
  it.each([
    ["a string-keyed field", 'class C { "constructor"; }'],
    ["one with an initializer", 'class C { "constructor" = 1; }'],
    ["a single-quoted one", "class C { 'constructor'; }"],
    ["one spelled with an escape", 'class C { "\\u0063onstructor"; }'],
    ["a static field", 'class C { static "constructor"; }'],
    [
      "a static field with an initializer",
      'class C { static "constructor" = 1; }',
    ],
    ["an `accessor` field", 'class C { accessor "constructor"; }'],
    ["a class expression's field", '(class { "constructor"; });'],
    [
      "an inner class's field",
      'class C { m() { class D { "constructor"; } } }',
    ],
  ])("refuses %s", (_what, source) => {
    expect(refusal(source)).toMatch(CONSTRUCTOR_FIELD);
  });

  it.each([
    ["a computed key", 'class C { ["constructor"]; }'],
    ["a static computed key", 'class C { static ["constructor"] = 1; }'],
    ["a longer name", 'class C { constructors; "constructor2"; }'],
    ["another case", 'class C { Constructor; "CONSTRUCTOR"; }'],
    ["an object literal's property", '({ constructor: 1, "constructor": 2 });'],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("names the position of the name", () => {
    expect(refusal('class C {\n  static "constructor" = 1;\n}')).toMatch(
      /^early\.js:2:10: /,
    );
  });
});

const STATIC_PROTOTYPE =
  /Classes may not have a static property named 'prototype'\./;

describe("early errors: a static member named `prototype`", () => {
  it.each([
    ["a field", "class C { static prototype; }"],
    ["a field with an initializer", "class C { static prototype = 1; }"],
    ["a string-keyed field", 'class C { static "prototype"; }'],
    ["a method", "class C { static prototype() {} }"],
    ["a string-keyed method", 'class C { static "prototype"() {} }'],
    ["a getter", "class C { static get prototype() { return 1; } }"],
    ["a setter", "class C { static set prototype(v) {} }"],
    ["a generator method", "class C { static *prototype() {} }"],
    ["an async method", "class C { static async prototype() {} }"],
    ["an async generator method", "class C { static async *prototype() {} }"],
    ["an `accessor` field", "class C { static accessor prototype; }"],
    ["one spelled with an escape", "class C { static \\u0070rototype; }"],
    ["a class expression's field", "(class { static prototype; });"],
    [
      "an inner class's method",
      "class C { m() { class D { static prototype() {} } } }",
    ],
  ])("refuses %s", (_what, source) => {
    expect(refusal(source)).toMatch(STATIC_PROTOTYPE);
  });

  it.each([
    ["a field that is not static", "class C { prototype; }"],
    ["a method that is not static", "class C { prototype() {} }"],
    [
      "an accessor that is not static",
      "class C { get prototype() { return 1; } }",
    ],
    ["a computed key", 'class C { static ["prototype"]; }'],
    ["a computed method key", 'class C { static ["prototype"]() {} }'],
    ["a private name", "class C { static #prototype; }"],
    ["a longer name", "class C { static prototypes; }"],
    [
      "a use of `prototype`",
      "class C { static m() { return this.prototype; } }",
    ],
    ["an object literal's members", "({ prototype: 1, prototype() {} });"],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("names the position of the name", () => {
    expect(refusal("class C {\n  static get prototype() {}\n}")).toMatch(
      /^early\.js:2:14: /,
    );
  });
});

const CONSTRUCTOR_ACCESSOR = /Class constructor may not be an accessor\./;
const CONSTRUCTOR_GENERATOR = /Class constructor may not be a generator\./;
const CONSTRUCTOR_ASYNC =
  /'async' modifier cannot appear on a constructor declaration\./;

describe("early errors: a constructor that is a special method", () => {
  it.each([
    [
      "a getter",
      "class C { get constructor() { return 1; } }",
      CONSTRUCTOR_ACCESSOR,
    ],
    ["a setter", "class C { set constructor(v) {} }", CONSTRUCTOR_ACCESSOR],
    [
      "a string-keyed getter",
      'class C { get "constructor"() { return 1; } }',
      CONSTRUCTOR_ACCESSOR,
    ],
    [
      "a string-keyed setter",
      'class C { set "constructor"(v) {} }',
      CONSTRUCTOR_ACCESSOR,
    ],
    [
      "a getter spelled with an escape",
      "class C { get \\u0063onstructor() { return 1; } }",
      CONSTRUCTOR_ACCESSOR,
    ],
    ["a generator", "class C { *constructor() {} }", CONSTRUCTOR_GENERATOR],
    [
      "a string-keyed generator",
      'class C { *"constructor"() {} }',
      CONSTRUCTOR_GENERATOR,
    ],
    [
      "an async generator",
      "class C { async *constructor() {} }",
      CONSTRUCTOR_GENERATOR,
    ],
    [
      "an async method",
      "class C { async constructor() {} }",
      CONSTRUCTOR_ASYNC,
    ],
    [
      "a string-keyed async method",
      'class C { async "constructor"() {} }',
      CONSTRUCTOR_ASYNC,
    ],
    [
      "a derived class's async method",
      "class C extends B { async constructor() { super(); } }",
      CONSTRUCTOR_ASYNC,
    ],
    [
      "a class expression's getter",
      "(class { get constructor() { return 1; } });",
      CONSTRUCTOR_ACCESSOR,
    ],
    [
      "an inner class's generator",
      "class C { m() { class D { *constructor() {} } } }",
      CONSTRUCTOR_GENERATOR,
    ],
  ])("refuses %s", (_what, source, message) => {
    expect(refusal(source)).toMatch(message);
  });

  it.each([
    ["a constructor", "class C { constructor() {} }"],
    ["a string-keyed constructor", 'class C { "constructor"() {} }'],
    ["a static method", "class C { static constructor() {} }"],
    ["a static getter", "class C { static get constructor() { return 1; } }"],
    ["a static setter", "class C { static set constructor(v) {} }"],
    ["a static generator", "class C { static *constructor() {} }"],
    ["a static async method", "class C { static async constructor() {} }"],
    ["a static async generator", "class C { static async *constructor() {} }"],
    ["a computed getter", 'class C { get ["constructor"]() { return 1; } }'],
    ["a computed generator", 'class C { *["constructor"]() {} }'],
    ["a computed async method", 'class C { async ["constructor"]() {} }'],
    ["an object literal's getter", "({ get constructor() { return 1; } });"],
    ["an object literal's setter", "({ set constructor(v) {} });"],
    ["an object literal's generator", "({ *constructor() {} });"],
    ["an object literal's async method", "({ async constructor() {} });"],
    ["an object literal's async generator", "({ async *constructor() {} });"],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("names the position of an accessor's name", () => {
    expect(refusal("class C {\n  get constructor() {}\n}")).toMatch(
      /^early\.js:2:7: /,
    );
  });

  it("names the position of a generator's name", () => {
    expect(refusal("class C {\n  async *constructor() {}\n}")).toMatch(
      /^early\.js:2:10: /,
    );
  });

  it("names the position of `async`", () => {
    expect(refusal("class C {\n  async constructor() {}\n}")).toMatch(
      /^early\.js:2:3: /,
    );
  });
});

const TWO_CONSTRUCTORS =
  /Multiple constructor implementations are not allowed\./;

describe("early errors: a second constructor", () => {
  it.each([
    ["two constructors", "class C { constructor() {} constructor() {} }"],
    [
      "a string-keyed second",
      'class C { constructor() {} "constructor"() {} }',
    ],
    ["a string-keyed first", 'class C { "constructor"() {} constructor() {} }'],
    [
      "two with members between",
      "class C { constructor() {} m() {} x; constructor(a) {} }",
    ],
    [
      "two in a derived class",
      "class C extends B { constructor() { super(); } constructor() { super(); } }",
    ],
    [
      "two in a class expression",
      "(class { constructor() {} constructor() {} });",
    ],
    [
      "two in an inner class",
      "class C { constructor() { class D { constructor() {} constructor() {} } } }",
    ],
  ])("refuses %s", (_what, source) => {
    expect(refusal(source)).toMatch(TWO_CONSTRUCTORS);
  });

  it.each([
    ["one constructor", "class C { constructor() {} }"],
    ["one string-keyed constructor", 'class C { "constructor"() {} }'],
    [
      "a constructor and a static method of the name",
      "class C { constructor() {} static constructor() {} }",
    ],
    [
      "two static accessors of the name",
      "class C { static get constructor() { return 1; } static set constructor(v) {} }",
    ],
    [
      "a constructor and a computed method",
      'class C { constructor() {} ["constructor"]() {} }',
    ],
    [
      "a constructor in each of two classes",
      "class C { constructor() {} } class D { constructor() {} }",
    ],
    [
      "an inner class's constructor",
      "class C { constructor() { class D { constructor() {} } } }",
    ],
    [
      "an object literal's two methods",
      "({ constructor() {}, constructor() {} });",
    ],
  ])("allows %s", (_what, source) => {
    expect(refusal(source)).toBeNull();
  });

  it("names the position of the second", () => {
    expect(
      refusal("class C {\n  constructor() {}\n  constructor() {}\n}"),
    ).toMatch(/^early\.js:3:3: /);
  });

  it("names the second of three", () => {
    expect(
      refusal(
        "class C {\n  constructor() {}\n  constructor() {}\n  constructor() {}\n}",
      ),
    ).toMatch(/^early\.js:3:3: /);
  });

  it("is reported after an error inside the first", () => {
    expect(
      refusal("class C {\n  constructor() { super(); }\n  constructor() {}\n}"),
    ).toMatch(/^early\.js:2:19: .*'super\(\)' is only allowed/);
  });
});

describe("early errors: the first of several in a class body", () => {
  it("reports a member's name ahead of what its body spells", () => {
    expect(
      refusal("class C {\n  static prototype() { return this.#x; }\n}"),
    ).toMatch(/^early\.js:2:10: .*static property named 'prototype'/);
  });

  it("reports an earlier member's body ahead of a later member's name", () => {
    expect(
      refusal("class C {\n  m() { return this.#x; }\n  static prototype;\n}"),
    ).toMatch(/^early\.js:2:21: .*Private name '#x' is not declared/);
  });

  it("reports a field named `constructor` ahead of a second constructor", () => {
    expect(
      refusal(
        'class C {\n  constructor() {}\n  "constructor";\n  constructor() {}\n}',
      ),
    ).toMatch(/^early\.js:3:3: .*field named 'constructor'/);
  });
});

const RESERVED_WORD =
  /Identifier expected\. '[a-z]+' is a reserved word in strict mode\./;

/** The words strict code may not use as an identifier. */
const STRICT_RESERVED = [
  "implements",
  "interface",
  "let",
  "package",
  "private",
  "protected",
  "public",
  "static",
  "yield",
];

describe("early errors: test262's strict reserved word negative", () => {
  // `test/language/global-code/yield-strict.js`, as thales assembles it:
  // the test is `onlyStrict`, so the directive goes on top.
  it("yield-strict.js", () => {
    expect(refusal('"use strict";\n$DONOTEVALUATE();\n\nyield;\n')).toMatch(
      /^early\.js:4:1: Identifier expected\. 'yield' is a reserved word in strict mode\.$/,
    );
  });

  it("parses as written, with no directive", () => {
    expect(refusal("$DONOTEVALUATE();\n\nyield;\n")).toBeNull();
  });
});

describe("early errors: a strict reserved word as an identifier", () => {
  // Each word in each of the three positions the rule names. `refused` is
  // under `"use strict"`, and the same text with no directive is sloppy
  // code, where every one of them is an identifier like any other.
  //
  //             reference  binding  label
  // implements  refused    refused  refused
  // interface   refused    refused  refused
  // let         refused    refused  refused
  // package     refused    refused  refused
  // private     refused    refused  refused
  // protected   refused    refused  refused
  // public      refused    refused  refused
  // static      refused    refused  refused
  // yield       refused    refused  refused
  const POSITIONS: [string, (word: string) => string][] = [
    ["reference", (word) => `${word};`],
    ["binding", (word) => `var ${word};`],
    ["label", (word) => `${word}: ;`],
  ];
  const TABLE = STRICT_RESERVED.flatMap((word) =>
    POSITIONS.map(([position, spell]): [string, string, string] => [
      word,
      position,
      spell(word),
    ]),
  );

  it.each(TABLE)("refuses `%s` as a %s in strict code", (word, _p, text) => {
    const message = refusal(`"use strict";\n${text}\n`);
    expect(message).toMatch(RESERVED_WORD);
    expect(message).toContain(`'${word}'`);
  });

  it.each(TABLE)("allows `%s` as a %s in sloppy code", (_word, _p, text) => {
    expect(refusal(`${text}\n`)).toBeNull();
  });

  // The other spellings of the three positions.
  it.each([
    ["a reference inside an expression", "f(public + 1);"],
    ["an assignment target", "public = 1;"],
    ["an update target", "public++;"],
    ["a shorthand property", "({ public });"],
    ["a shorthand assignment target", "({ public } = o);"],
    ["a renamed assignment target", "({ x: public } = o);"],
    ["a computed key", "({ [public]: 1 });"],
    ["a `let` binding", "let public;"],
    ["a `const` binding", "const public = 1;"],
    ["a function's name", "function public() {}"],
    ["a function expression's name", "(function public() {});"],
    ["a parameter", "function f(public) {}"],
    ["an arrow function's parameter", "(public) => 1;"],
    ["an arrow function's bare parameter", "public => 1;"],
    ["a rest parameter", "function f(...public) {}"],
    ["a destructured binding", "var { public } = o;"],
    ["a renamed destructured binding", "var { x: public } = o;"],
    ["an array-destructured binding", "var [public] = o;"],
    ["a `catch` parameter", "try {} catch (public) {}"],
    ["a class's name", "class public {}"],
    ["a class expression's name", "(class public {});"],
    ["the label of a `break`", "a: while (x) { break public; }"],
    ["the label of a `continue`", "a: while (x) { continue public; }"],
  ])("refuses %s", (_name, text) => {
    expect(refusal(`"use strict";\n${text}\n`)).toMatch(RESERVED_WORD);
    // The same text with a word that is not reserved, which the two
    // jumps are still refused for: they have no such label.
    const plain = text.replaceAll("public", "open");
    expect(refusal(`"use strict";\n${plain}\n`) ?? "").not.toMatch(
      RESERVED_WORD,
    );
  });

  it("refuses the word however it is spelled", () => {
    expect(refusal('"use strict";\nvar l\\u0065t;\n')).toMatch(
      /'let' is a reserved word in strict mode\./,
    );
  });

  it("names the position of the word", () => {
    expect(refusal('"use strict";\nf(1, yield);\n')).toMatch(
      /^early\.js:2:6: /,
    );
  });

  it("reports a reserved label ahead of the jump it does not have", () => {
    expect(refusal('"use strict";\nwhile (x) { break yield; }\n')).toMatch(
      RESERVED_WORD,
    );
  });
});

describe("early errors: a strict reserved word that is no identifier", () => {
  const NAMES: [string, (word: string) => string][] = [
    ["an object key", (word) => `({ ${word}: 1 });`],
    ["a member access", (word) => `o.${word};`],
    ["an optional member access", (word) => `o?.${word};`],
    ["an object's method", (word) => `({ ${word}() {} });`],
    ["an object's getter", (word) => `({ get ${word}() { return 1; } });`],
    ["a class's method", (word) => `class C { ${word}() {} }`],
    ["a class's static method", (word) => `class C { static ${word}() {} }`],
    ["a class's setter", (word) => `class C { set ${word}(v) {} }`],
    ["a class's field", (word) => `class C { ${word} = 1; }`],
    ["a destructuring key", (word) => `var { ${word}: x } = o;`],
    ["an assignment pattern's key", (word) => `({ ${word}: x } = o);`],
    ["a string", (word) => `"${word}";`],
  ];

  it.each(
    STRICT_RESERVED.flatMap((word) =>
      NAMES.map(([name, spell]): [string, string, string] => [
        word,
        name,
        spell(word),
      ]),
    ),
  )("allows `%s` as %s", (_word, _name, text) => {
    expect(refusal(`"use strict";\n${text}\n`)).toBeNull();
  });

  it("leaves `yield` in a generator to the lowering", () => {
    expect(
      refusal('"use strict";\nfunction* g() { yield; yield 1; }\n'),
    ).toBeNull();
  });
});

describe("early errors: where code is strict", () => {
  it.each([
    ["a function's body", 'function f() { "use strict"; var yield; }'],
    ["its own name", 'function yield() { "use strict"; }'],
    ["a function expression's name", '(function yield() { "use strict"; });'],
    ["its parameter", 'function f(yield) { "use strict"; }'],
    ["an arrow function's parameter", '(yield) => { "use strict"; };'],
    ["a method's parameter", '({ m(yield) { "use strict"; } });'],
    ["a function inside it", 'function f() { "use strict"; () => yield; }'],
    ["a later directive", 'function f() { "a"; "use strict"; var yield; }'],
    ["a single-quoted directive", "function f() { 'use strict'; var yield; }"],
    [
      "a function inside a strict script",
      '"use strict";\nfunction f() { yield; }',
    ],
    ["a class's body", "class C { m() { var yield; } }"],
    ["a class's name", "class yield {}"],
    ["a class's `extends`", "(class extends yield {});"],
    ["a class's computed key", "(class { [yield]() {} });"],
    ["a class's field initializer", "class C { x = yield; }"],
    ["a class's static block", "class C { static { yield; } }"],
    ["a function inside a class", "class C { m() { return () => yield; } }"],
  ])("refuses a reserved word in %s", (_name, text) => {
    expect(refusal(`${text}\n`)).toMatch(RESERVED_WORD);
  });

  it.each([
    ["before a strict function", 'yield; function f() { "use strict"; }'],
    ["after a strict function", 'function f() { "use strict"; } yield;'],
    ["after a class", "class C {} yield;"],
    ["with a directive after a statement", 'f(); "use strict"; yield;'],
    ["with a parenthesized string", '("use strict"); yield;'],
    ["with an escaped directive", '"use\\x20strict"; yield;'],
    ["with another directive", '"use strong"; yield;'],
    [
      "in a function with a directive after a statement",
      'function f() { f(); "use strict"; yield; }',
    ],
    ["in an arrow function with no block", '() => "use strict" + yield;'],
  ])("allows a reserved word %s", (_name, text) => {
    expect(refusal(`${text}\n`)).toBeNull();
  });

  it("refuses one in a TypeScript module's stripped text", () => {
    // `stripTypes` puts the directive on top of every module's text.
    expect(
      refusal(stripTypes("export const yield = 1;\n", "early.ts")),
    ).toMatch(RESERVED_WORD);
  });
});
