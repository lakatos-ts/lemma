import { describe, expect, it } from "vitest";
import { ParseError, parseScript } from "../src/estree.js";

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
