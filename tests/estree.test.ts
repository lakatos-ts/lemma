import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ParseError, parseScript } from "../src/estree.js";
import { schemaValidator } from "./helpers/schema-validator.js";

const validate = schemaValidator(
  new URL("../schemas/tarski-estree.schema.json", import.meta.url),
  "ESTree document",
);

const fixture = (name: string): string =>
  fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));

const read = (name: string): string => readFileSync(fixture(name), "utf8");

// The goldens are the seam itself, not a convenience: the Lean decoder is
// written to the same schema, and thales's `Test/Tarski/fixtures/` holds a
// copy of numeric-loop's that the binary is run on in CI. A diff here is
// a change to the contract between the two languages.
const FIXTURES = [
  "numeric-loop",
  "arithmetic",
  "if-else-block",
  "const-reassign",
  "template",
  "counter",
  "factorial",
  "prototype-chain",
  "arrow-this",
  "default-param",
  "errors",
  "uncaught",
  "labeled-loops",
  "finally-return",
  "harness-floor",
  "compare-array",
  "print",
  "number-math",
  "for-switch-var",
  "number-conversions",
  "class-box",
  "emitter-classes",
  "hoisting-arguments",
  "exe-example",
  "object-function",
  "template-object",
  "symbol-json-error",
  "iterators",
  "array-builtins",
  "new-target",
];

describe("parseScript", () => {
  for (const name of FIXTURES) {
    it(`matches the golden document for ${name}.js`, () => {
      const program = parseScript(read(`${name}.js`), `${name}.js`);
      expect(program).toEqual(JSON.parse(read(`${name}.estree.json`)));
    });

    it(`emits a document the schema accepts for ${name}.js`, () => {
      validate(parseScript(read(`${name}.js`), `${name}.js`));
    });
  }

  it("keeps the strict-mode directive as a directive, not an expression", () => {
    const program = parseScript('"use strict";\n1;\n', "d.js");
    expect(program.body[0]).toEqual({
      type: "ExpressionStatement",
      expression: { type: "Literal", value: "use strict", raw: '"use strict"' },
      directive: "use strict",
    });
  });

  // Only the *leading* run of string-literal statements is the prologue;
  // a string statement after real code is an ordinary expression, and it
  // carries no `directive`, which is what the Lean side reads.
  it("treats a later string statement as an expression, not a directive", () => {
    const program = parseScript('"use strict";\n1;\n"use asm";\n', "d.js");
    expect(program.body[2]).toEqual({
      type: "ExpressionStatement",
      expression: { type: "Literal", value: "use asm", raw: '"use asm"' },
    });
  });

  it("replaces a construct outside the slice with its tsc kind, in place", () => {
    const program = parseScript('"use strict";\ndebugger;\n', "u.js");
    expect(program).toEqual({
      type: "Program",
      sourceType: "script",
      body: [
        {
          type: "ExpressionStatement",
          expression: {
            type: "Literal",
            value: "use strict",
            raw: '"use strict"',
          },
          directive: "use strict",
        },
        { type: "Unsupported", kind: "DebuggerStatement" },
      ],
    });
  });

  // ESTree gives the short-circuiting operators a node of their own,
  // because they do not evaluate both operands.
  it("gives the short-circuiting operators a LogicalExpression", () => {
    const program = parseScript('"use strict";\n1 && 2;\n1 ?? 2;\n', "l.js");
    expect(program.body[1]).toEqual({
      type: "ExpressionStatement",
      expression: {
        type: "LogicalExpression",
        operator: "&&",
        left: { type: "Literal", value: 1, raw: "1" },
        right: { type: "Literal", value: 2, raw: "2" },
      },
    });
    // `??` is written out with them and refused by the Lean decoder.
    expect(program.body[2]).toMatchObject({
      expression: { type: "LogicalExpression", operator: "??" },
    });
    validate(program);
  });

  it("gives typeof the unary operator ESTree spells it with", () => {
    const program = parseScript('"use strict";\ntypeof x;\n', "t.js");
    expect(program.body[1]).toEqual({
      type: "ExpressionStatement",
      expression: {
        type: "UnaryExpression",
        operator: "typeof",
        argument: { type: "Identifier", name: "x" },
        prefix: true,
      },
    });
  });

  it("distinguishes a dot access from a bracket access by computed", () => {
    const program = parseScript('"use strict";\no.x;\no[k];\n', "m.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "MemberExpression",
        computed: false,
        property: { type: "Identifier", name: "x" },
      },
    });
    expect(program.body[2]).toMatchObject({
      expression: {
        type: "MemberExpression",
        computed: true,
        property: { type: "Identifier", name: "k" },
      },
    });
    validate(program);
  });

  it("writes a member target as the assignment's left", () => {
    const program = parseScript('"use strict";\no.x = 1;\n', "a.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "AssignmentExpression",
        operator: "=",
        left: { type: "MemberExpression", computed: false },
      },
    });
    validate(program);
  });

  it("gives new with no argument list an empty arguments", () => {
    const program = parseScript('"use strict";\nnew F;\nnew F(1);\n', "c.js");
    expect(program.body[1]).toMatchObject({
      expression: { type: "NewExpression", arguments: [] },
    });
    expect(program.body[2]).toMatchObject({
      expression: {
        type: "NewExpression",
        arguments: [{ type: "Literal", value: 1, raw: "1" }],
      },
    });
    validate(program);
  });

  // `async` and `generator` are real syntax whose semantics the epic does
  // not model: the bridge writes the flags and the Lean decoder names
  // them, as it does for `var`.
  it("emits the async and generator flags rather than refusing them", () => {
    const program = parseScript(
      '"use strict";\nasync function f() {}\nfunction* g() {}\n',
      "g.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "FunctionDeclaration",
      async: true,
      generator: false,
    });
    expect(program.body[2]).toMatchObject({
      type: "FunctionDeclaration",
      async: false,
      generator: true,
    });
    validate(program);
  });

  it("marks a concise arrow body with expression: true", () => {
    const program = parseScript(
      '"use strict";\nconst f = (x) => x;\nconst g = () => {};\n',
      "ar.js",
    );
    expect(program.body[1]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ArrowFunctionExpression",
            expression: true,
            body: { type: "Identifier", name: "x" },
          },
        },
      ],
    });
    expect(program.body[2]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ArrowFunctionExpression",
            expression: false,
            body: { type: "BlockStatement", body: [] },
          },
        },
      ],
    });
    validate(program);
  });

  // Spread is the one object-literal member still outside the slice; it
  // stands where it appeared, so the literal itself still reaches the
  // Lean decoder.
  it("emits a SpreadElement for an object literal's spread", () => {
    const program = parseScript('"use strict";\nconst o = { ...p };\n', "p.js");
    expect(program.body[1]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ObjectExpression",
            properties: [
              {
                type: "SpreadElement",
                argument: { type: "Identifier", name: "p" },
              },
            ],
          },
        },
      ],
    });
    validate(program);
  });

  // Every other member form is in the slice, and each carries the three
  // flags that say which spelling it was.
  const LITERAL_MEMBERS: [string, string, unknown][] = [
    [
      "a shorthand property",
      "{ a }",
      {
        type: "Property",
        key: { type: "Identifier", name: "a" },
        value: { type: "Identifier", name: "a" },
        kind: "init",
        computed: false,
        shorthand: true,
        method: false,
      },
    ],
    [
      "a computed key",
      "{ [k]: 1 }",
      {
        type: "Property",
        key: { type: "Identifier", name: "k" },
        value: { type: "Literal", value: 1 },
        kind: "init",
        computed: true,
        shorthand: false,
        method: false,
      },
    ],
    [
      "a numeric key",
      "{ 1: 2 }",
      {
        type: "Property",
        key: { type: "Literal", value: 1, raw: "1" },
        kind: "init",
        computed: false,
        shorthand: false,
        method: false,
      },
    ],
    [
      "a method",
      "{ m() {} }",
      {
        type: "Property",
        key: { type: "Identifier", name: "m" },
        value: { type: "FunctionExpression", id: null, generator: false },
        kind: "init",
        computed: false,
        shorthand: false,
        method: true,
      },
    ],
    [
      "a getter",
      "{ get g() { return 1; } }",
      {
        type: "Property",
        key: { type: "Identifier", name: "g" },
        value: { type: "FunctionExpression", params: [] },
        kind: "get",
        computed: false,
        shorthand: false,
        method: false,
      },
    ],
    [
      "a setter",
      "{ set s(v) {} }",
      {
        type: "Property",
        key: { type: "Identifier", name: "s" },
        value: { type: "FunctionExpression" },
        kind: "set",
        computed: false,
        shorthand: false,
        method: false,
      },
    ],
    [
      // The flag is on the value, where the Lean decoder refuses it under
      // the name every other function form's does.
      "an async method",
      "{ async m() {} }",
      {
        type: "Property",
        value: { type: "FunctionExpression", async: true },
        kind: "init",
        method: true,
      },
    ],
    [
      "a generator method",
      "{ *g() {} }",
      {
        type: "Property",
        value: { type: "FunctionExpression", generator: true },
        kind: "init",
        method: true,
      },
    ],
    [
      // B.3.1's `__proto__` is an ordinary `Property` here; what it means
      // is the Lean side's business.
      "a __proto__ member",
      "{ __proto__: null }",
      {
        type: "Property",
        key: { type: "Identifier", name: "__proto__" },
        value: { type: "Literal", value: null },
        kind: "init",
        computed: false,
        shorthand: false,
        method: false,
      },
    ],
  ];

  for (const [what, source, member] of LITERAL_MEMBERS) {
    it(`emits ${what} as a Property`, () => {
      const program = parseScript(
        `"use strict";\nconst o = ${source};\n`,
        "p.js",
      );
      expect(program.body[1]).toMatchObject({
        declarations: [
          {
            init: { type: "ObjectExpression", properties: [member] },
          },
        ],
      });
      validate(program);
    });
  }

  // What a member may still not spell. `{ a = 1 }` is a
  // CoverInitializedName — a destructuring pattern caught in an
  // expression position — and the other two are TypeScript.
  const REFUSED_MEMBERS: [string, string, string][] = [
    ["an initialized shorthand", "{ a = 1 }", "EqualsToken"],
    ["a private key", "{ #x: 2 }", "PrivateIdentifier"],
    ["a private method key", "{ #x() {} }", "PrivateIdentifier"],
    ["a TypeScript modifier", "{ readonly m() {} }", "ReadonlyKeyword"],
    ["a return type annotation", "{ m(): number {} }", "NumberKeyword"],
    ["a type parameter", "{ m<T>() {} }", "TypeParameter"],
  ];

  for (const [what, source, kind] of REFUSED_MEMBERS) {
    it(`refuses ${what} in place`, () => {
      const program = parseScript(
        `"use strict";\nconst o = ${source};\n`,
        "p.js",
      );
      expect(program.body[1]).toMatchObject({
        declarations: [
          {
            init: {
              type: "ObjectExpression",
              properties: [{ type: "Unsupported", kind }],
            },
          },
        ],
      });
      validate(program);
    });
  }

  // A class arrives whole: the members carry their kind, their key type,
  // and which side of the class they are on, and the Lean decoder is what
  // refuses the ones outside the slice.
  it("emits a ClassDeclaration with its members", () => {
    const program = parseScript(
      '"use strict";\nclass A {\n  x = 1;\n  #v = 2;\n  static s = 3;\n' +
        "  constructor(v) {}\n  get g() { return 1; }\n  set g(w) {}\n" +
        "  m() {}\n  static sm() {}\n}\n",
      "c.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "ClassDeclaration",
      id: { type: "Identifier", name: "A" },
      superClass: null,
      body: {
        type: "ClassBody",
        body: [
          {
            type: "PropertyDefinition",
            key: { type: "Identifier", name: "x" },
            static: false,
          },
          {
            type: "PropertyDefinition",
            key: { type: "PrivateIdentifier", name: "v" },
            static: false,
          },
          {
            type: "PropertyDefinition",
            key: { type: "Identifier", name: "s" },
            static: true,
          },
          { type: "MethodDefinition", kind: "constructor", static: false },
          { type: "MethodDefinition", kind: "get", static: false },
          { type: "MethodDefinition", kind: "set", static: false },
          { type: "MethodDefinition", kind: "method", static: false },
          { type: "MethodDefinition", kind: "method", static: true },
        ],
      },
    });
    validate(program);
  });

  // tsc parses `static constructor() {}` as a constructor that has a
  // modifier. JavaScript has it as a static method of that name, beside
  // whatever constructor the class has.
  it("emits a static member named `constructor` as a static method", () => {
    const program = parseScript(
      '"use strict";\nclass A {\n  constructor() {}\n' +
        "  static constructor(v) {}\n}\n" +
        'class B {\n  static async "constructor"() {}\n}\n',
      "s.js",
    );
    expect(program.body[1]).toMatchObject({
      body: {
        body: [
          { type: "MethodDefinition", kind: "constructor", static: false },
          {
            type: "MethodDefinition",
            key: { type: "Identifier", name: "constructor" },
            value: { params: [{ type: "Identifier", name: "v" }] },
            kind: "method",
            static: true,
          },
        ],
      },
    });
    expect(program.body[2]).toMatchObject({
      body: {
        body: [
          {
            type: "MethodDefinition",
            key: { type: "Identifier", name: "constructor" },
            value: { async: true },
            kind: "method",
            static: true,
          },
        ],
      },
    });
    validate(program);
  });

  it("gives a field without an initializer a null value", () => {
    const program = parseScript('"use strict";\nclass A {\n  x;\n}\n', "f.js");
    expect(program.body[1]).toMatchObject({
      body: { body: [{ type: "PropertyDefinition", value: null }] },
    });
    validate(program);
  });

  it("names a class expression, or does not", () => {
    const named = parseScript('"use strict";\nconst C = class N {};\n', "n.js");
    expect(named.body[1]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ClassExpression",
            id: { type: "Identifier", name: "N" },
          },
        },
      ],
    });
    validate(named);
    const anon = parseScript('"use strict";\nconst C = class {};\n', "a.js");
    expect(anon.body[1]).toMatchObject({
      declarations: [{ init: { type: "ClassExpression", id: null } }],
    });
    validate(anon);
  });

  it("carries a heritage clause, including `extends null`", () => {
    const extended = parseScript(
      '"use strict";\nclass A extends B {}\n',
      "e.js",
    );
    expect(extended.body[1]).toMatchObject({
      superClass: { type: "Identifier", name: "B" },
    });
    validate(extended);
    const nulled = parseScript(
      '"use strict";\nclass A extends null {}\n',
      "en.js",
    );
    expect(nulled.body[1]).toMatchObject({
      superClass: { type: "Literal", value: null },
    });
    validate(nulled);
  });

  // `super` is not an expression: it stands in the two positions the
  // schema admits it in and nowhere else.
  it("gives `super` its own node in a call and in a member access", () => {
    const program = parseScript(
      '"use strict";\nclass A extends B {\n  constructor() { super(1); }\n' +
        "  m() { return super.m(); }\n}\n",
      "s.js",
    );
    const body = (program.body[1] as { body: { body: unknown[] } }).body.body;
    expect(body[0]).toMatchObject({
      value: {
        body: {
          body: [
            {
              expression: {
                type: "CallExpression",
                callee: { type: "Super" },
              },
            },
          ],
        },
      },
    });
    expect(body[1]).toMatchObject({
      value: {
        body: {
          body: [
            {
              argument: {
                callee: {
                  type: "MemberExpression",
                  object: { type: "Super" },
                },
              },
            },
          ],
        },
      },
    });
    validate(program);
  });

  it("writes to a private name through a PrivateIdentifier property", () => {
    const program = parseScript(
      '"use strict";\nclass A {\n  #v;\n  constructor() { this.#v = 1; }\n}\n',
      "w.js",
    );
    expect(program.body[1]).toMatchObject({
      body: {
        body: [
          {},
          {
            value: {
              body: {
                body: [
                  {
                    expression: {
                      type: "AssignmentExpression",
                      left: {
                        type: "MemberExpression",
                        property: { type: "PrivateIdentifier", name: "v" },
                      },
                    },
                  },
                ],
              },
            },
          },
        ],
      },
    });
    validate(program);
  });

  // A class member outside the slice stands where it appeared, so the
  // class itself still reaches the Lean decoder — a private method
  // arrives whole.
  const CLASS_MEMBERS: [string, string, string][] = [
    ["a computed key", "[k]() {}", "ComputedPropertyName"],
    ["an `accessor` field", "accessor x = 1;", "AccessorKeyword"],
    ["a type annotation", "x: number = 1;", "NumberKeyword"],
    ["an optional marker", "x?;", "QuestionToken"],
    ["a `private` modifier", "private x;", "PrivateKeyword"],
    ["a `readonly` modifier", "readonly x;", "ReadonlyKeyword"],
    ["a parameter property", "constructor(public x) {}", "PublicKeyword"],
    ["a computed field key", "[k] = 1;", "ComputedPropertyName"],
    ["a definite-assignment marker", "x!;", "ExclamationToken"],
    ["a `declare` modifier", "declare x;", "DeclareKeyword"],
    ["an index signature", "[k: string]: number;", "IndexSignature"],
  ];

  for (const [what, member, kind] of CLASS_MEMBERS) {
    it(`replaces ${what} in place`, () => {
      const program = parseScript(
        `"use strict";\nclass A {\n  ${member}\n}\n`,
        "m.js",
      );
      expect(JSON.stringify(program)).toContain(`"kind":"${kind}"`);
      validate(program);
    });
  }

  // A string or a numeric key is a member the schema admits and the Lean
  // decoder refuses the numeric one of, so the bridge has to emit both.
  it("emits a string and a numeric member key", () => {
    const program = parseScript(
      '"use strict";\nclass A {\n  "s"() {}\n  1() {}\n  "f" = 1;\n  2 = 2;\n}\n',
      "k.js",
    );
    expect(program.body[1]).toMatchObject({
      body: {
        body: [
          { type: "MethodDefinition", key: { type: "Literal", value: "s" } },
          { type: "MethodDefinition", key: { type: "Literal", value: 1 } },
          { type: "PropertyDefinition", key: { type: "Literal", value: "f" } },
          { type: "PropertyDefinition", key: { type: "Literal", value: 2 } },
        ],
      },
    });
    validate(program);
  });

  // The TypeScript-only parts of a method signature, each refused where
  // it stands rather than taking the method with it.
  const METHOD_SIGNATURES: [string, string, string][] = [
    ["a return type", "m(): number {}", "NumberKeyword"],
    ["an optional marker", "m?() {}", "QuestionToken"],
    ["a type parameter list", "m<T>() {}", "TypeParameter"],
    ["no body at all", "m();", "MethodDeclaration"],
    ["an overload signature", "constructor();", "Constructor"],
  ];

  for (const [what, member, kind] of METHOD_SIGNATURES) {
    it(`replaces a method with ${what} in place`, () => {
      const program = parseScript(
        `"use strict";\nclass A {\n  ${member}\n}\n`,
        "ms.js",
      );
      expect(program.body[1]).toMatchObject({
        body: { body: [{ type: "Unsupported", kind }] },
      });
      validate(program);
    });
  }

  it("keeps a private method with its private key", () => {
    const program = parseScript(
      '"use strict";\nclass A {\n  #m() {}\n}\n',
      "pm.js",
    );
    expect(program.body[1]).toMatchObject({
      body: {
        body: [
          {
            type: "MethodDefinition",
            kind: "method",
            key: { type: "PrivateIdentifier", name: "m" },
          },
        ],
      },
    });
    validate(program);
  });

  it("keeps a static block as a StaticBlock with its statements", () => {
    const program = parseScript(
      `"use strict";\nclass A {\n  static x = 1;\n  static { A.y = A.x + 1; }\n}\n`,
      "m.js",
    );
    const cls = program.body[1];
    expect(cls?.type).toBe("ClassDeclaration");
    if (cls?.type !== "ClassDeclaration") return;
    const block = cls.body.body[1];
    expect(block).toMatchObject({ type: "StaticBlock" });
    if (block?.type !== "StaticBlock") return;
    expect(block.body).toHaveLength(1);
    expect(block.body[0]?.type).toBe("ExpressionStatement");
    validate(program);
  });

  // These three say something about the class itself, not about one
  // member, so the whole class leaves the slice.
  const WHOLE_CLASS: [string, string, string][] = [
    ["an implements clause", "class A implements B {}", "HeritageClause"],
    ["a type parameter list", "class A<T> {}", "TypeParameter"],
    ["a decorator", "@dec class A {}", "Decorator"],
  ];

  for (const [what, source, kind] of WHOLE_CLASS) {
    it(`refuses a class with ${what} as a whole`, () => {
      const program = parseScript(`"use strict";\n${source}\n`, "wc.js");
      expect(program.body[1]).toEqual({ type: "Unsupported", kind });
      validate(program);
    });
  }

  // A class *expression* leaves the slice as a whole for the same
  // reasons a declaration does.
  it("refuses a class expression with a type parameter list", () => {
    const program = parseScript(
      '"use strict";\nconst C = class<T> {};\n',
      "ce.js",
    );
    expect(program.body[1]).toMatchObject({
      declarations: [{ init: { type: "Unsupported", kind: "TypeParameter" } }],
    });
    validate(program);
  });

  it("drops a stray semicolon between members", () => {
    const program = parseScript(
      '"use strict";\nclass A {\n  ;\n  m() {}\n}\n',
      "sc.js",
    );
    expect(program.body[1]).toMatchObject({
      body: { body: [{ type: "MethodDefinition" }] },
    });
    validate(program);
  });

  it("gives `new.target` its ESTree node", () => {
    const program = parseScript(
      '"use strict";\nfunction f() { return new.target; }\n',
      "nt.js",
    );
    expect(program.body[1]).toMatchObject({
      body: {
        body: [
          {
            type: "ReturnStatement",
            argument: {
              type: "MetaProperty",
              meta: { type: "Identifier", name: "new" },
              property: { type: "Identifier", name: "target" },
            },
          },
        ],
      },
    });
    validate(program);
  });

  // tsc's kind is the same for both meta-properties; only `new.target`
  // is a script's.
  it("refuses `import.meta`", () => {
    const program = parseScript('"use strict";\nimport.meta;\n', "im.js");
    expect(program.body[1]).toMatchObject({
      expression: { type: "Unsupported", kind: "MetaProperty" },
    });
    validate(program);
  });

  it("refuses a document whose MetaProperty is not `new.target`", () => {
    expect(() =>
      validate({
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "MetaProperty",
              meta: { type: "Identifier", name: "import" },
              property: { type: "Identifier", name: "meta" },
            },
          },
        ],
      }),
    ).toThrow();
  });

  it("gives a throw its argument", () => {
    const program = parseScript('"use strict";\nthrow e;\n', "th.js");
    expect(program.body[1]).toEqual({
      type: "ThrowStatement",
      argument: { type: "Identifier", name: "e" },
    });
    validate(program);
  });

  it("writes all three parts of a try", () => {
    const program = parseScript(
      '"use strict";\ntry { } catch (e) { } finally { }\n',
      "t.js",
    );
    expect(program.body[1]).toEqual({
      type: "TryStatement",
      block: { type: "BlockStatement", body: [] },
      handler: {
        type: "CatchClause",
        param: { type: "Identifier", name: "e" },
        body: { type: "BlockStatement", body: [] },
      },
      finalizer: { type: "BlockStatement", body: [] },
    });
    validate(program);
  });

  // The optional-binding form and the clause-less form: each absent part
  // is null rather than missing, because the Lean decoder reads a field.
  it("gives an absent catch binding, catch clause, or finalizer null", () => {
    const program = parseScript(
      '"use strict";\ntry { } catch { }\ntry { } finally { }\n',
      "t2.js",
    );
    expect(program.body[1]).toMatchObject({
      handler: { type: "CatchClause", param: null },
      finalizer: null,
    });
    expect(program.body[2]).toMatchObject({
      handler: null,
      finalizer: { type: "BlockStatement", body: [] },
    });
    validate(program);
  });

  // A destructuring catch binding is refused in place, so the clause —
  // and the `try` around it — survives, as an out-of-slice parameter
  // leaves its function standing.
  it("emits an ObjectPattern for a destructuring catch binding", () => {
    const program = parseScript(
      '"use strict";\ntry { } catch ({ message }) { }\n',
      "t3.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "TryStatement",
      handler: {
        type: "CatchClause",
        param: {
          type: "ObjectPattern",
          properties: [
            {
              type: "Property",
              key: { type: "Identifier", name: "message" },
              value: { type: "Identifier", name: "message" },
              shorthand: true,
            },
          ],
        },
      },
    });
    validate(program);
  });

  it("gives a labelled loop its label and both jumps theirs", () => {
    const program = parseScript(
      '"use strict";\na: while (x) { break a; continue a; }\n',
      "lb.js",
    );
    expect(program.body[1]).toEqual({
      type: "LabeledStatement",
      label: { type: "Identifier", name: "a" },
      body: {
        type: "WhileStatement",
        test: { type: "Identifier", name: "x" },
        body: {
          type: "BlockStatement",
          body: [
            {
              type: "BreakStatement",
              label: { type: "Identifier", name: "a" },
            },
            {
              type: "ContinueStatement",
              label: { type: "Identifier", name: "a" },
            },
          ],
        },
      },
    });
    validate(program);
  });

  // A jump with nowhere to go is an early error (`early-errors.test.ts`),
  // so these stand in a loop.
  it("gives an unlabelled break a null label", () => {
    const program = parseScript(
      '"use strict";\nwhile (a) {\n  break;\n  continue;\n}\n',
      "br.js",
    );
    const loop = program.body[1] as { body: { body: unknown[] } };
    expect(loop.body.body[0]).toEqual({ type: "BreakStatement", label: null });
    expect(loop.body.body[1]).toEqual({
      type: "ContinueStatement",
      label: null,
    });
    validate(program);
  });

  it("writes instanceof as a BinaryExpression operator", () => {
    const program = parseScript('"use strict";\nx instanceof Y;\n', "io.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "BinaryExpression",
        operator: "instanceof",
        left: { type: "Identifier", name: "x" },
        right: { type: "Identifier", name: "Y" },
      },
    });
    validate(program);
  });

  // `**` is an ordinary `BinaryExpression` in ESTree, and the parser has
  // already resolved its right-associativity, so the bridge has nothing
  // to say about it: `2 ** 3 ** 2` nests to the right.
  it("writes ** as a BinaryExpression operator", () => {
    const program = parseScript('"use strict";\n2 ** 3;\n', "pow.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "BinaryExpression",
        operator: "**",
        left: { type: "Literal", value: 2 },
        right: { type: "Literal", value: 3 },
      },
    });
    validate(program);
  });

  it("nests ** to the right", () => {
    const program = parseScript('"use strict";\n2 ** 3 ** 2;\n', "pow2.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "BinaryExpression",
        operator: "**",
        left: { type: "Literal", value: 2 },
        right: {
          type: "BinaryExpression",
          operator: "**",
          left: { type: "Literal", value: 3 },
          right: { type: "Literal", value: 2 },
        },
      },
    });
    validate(program);
  });

  // A private name is not a property key: it is a name the class's own
  // scope resolves, which is why it has a node of its own rather than
  // being an Identifier.
  it("emits a private-name property", () => {
    const program = parseScript(
      '"use strict";\nclass A { #x; static h(o) { return o.#x; } }\n',
      "pr.js",
    );
    expect(JSON.stringify(program)).toContain(
      '"property":{"type":"PrivateIdentifier","name":"x"}',
    );
    validate(program);
  });

  // `#x in o` is the one place a private name stands alone.
  it("emits a private name as the left operand of in", () => {
    const program = parseScript(
      '"use strict";\nclass A { #x; static h(o) { return #x in o; } }\n',
      "pin.js",
    );
    expect(JSON.stringify(program)).toContain(
      '"left":{"type":"PrivateIdentifier","name":"x"}',
    );
    validate(program);
  });

  it("gives a bare return a null argument", () => {
    const program = parseScript(
      '"use strict";\nfunction f() { return; }\n',
      "r.js",
    );
    expect(program.body[1]).toMatchObject({
      body: {
        type: "BlockStatement",
        body: [{ type: "ReturnStatement", argument: null }],
      },
    });
    validate(program);
  });

  it("keeps a string or numeric object key as the literal it is", () => {
    const program = parseScript(
      '"use strict";\nconst o = { "a b": 1, 2: 3 };\n',
      "k.js",
    );
    expect(program.body[1]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ObjectExpression",
            properties: [
              { key: { type: "Literal", value: "a b", raw: '"a b"' } },
              { key: { type: "Literal", value: 2, raw: "2" } },
            ],
          },
        },
      ],
    });
    validate(program);
  });

  // A named function expression binds its own name inside itself; the
  // schema's `id` is where that name arrives.
  it("keeps a function expression's own name", () => {
    const program = parseScript(
      '"use strict";\nconst f = function fac(n) { return n; };\n',
      "fe.js",
    );
    expect(program.body[1]).toMatchObject({
      declarations: [
        {
          init: {
            type: "FunctionExpression",
            id: { type: "Identifier", name: "fac" },
          },
        },
      ],
    });
    validate(program);
  });

  // An optional chain short-circuits the whole chain, which is semantics
  // of its own: the access leaves the slice as a whole.
  it("refuses an optional chain as one node", () => {
    const program = parseScript(
      '"use strict";\na?.b;\nf?.();\na?.[b];\n',
      "q.js",
    );
    expect(program.body[1]).toMatchObject({
      expression: { type: "Unsupported", kind: "PropertyAccessExpression" },
    });
    expect(program.body[2]).toMatchObject({
      expression: { type: "Unsupported", kind: "CallExpression" },
    });
    expect(program.body[3]).toMatchObject({
      expression: { type: "Unsupported", kind: "ElementAccessExpression" },
    });
    validate(program);
  });

  it("writes an array literal's elements in order", () => {
    const program = parseScript(
      '"use strict";\nconst xs = [1, "a", x];\n',
      "a.js",
    );
    expect(program.body[1]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ArrayExpression",
            elements: [
              { type: "Literal", value: 1 },
              { type: "Literal", value: "a" },
              { type: "Identifier", name: "x" },
            ],
          },
        },
      ],
    });
    validate(program);
  });

  // A hole and a spread are each refused where they stand, as an
  // object-literal member and a call argument are, so the literal around
  // them still reaches the Lean decoder.
  it("emits a null element for a hole and a SpreadElement for a spread", () => {
    const program = parseScript(
      '"use strict";\nconst a = [1, , 2];\nconst b = [...xs, 1];\n',
      "h.js",
    );
    expect(program.body[1]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ArrayExpression",
            elements: [
              { type: "Literal", value: 1 },
              null,
              { type: "Literal", value: 2 },
            ],
          },
        },
      ],
    });
    expect(program.body[2]).toMatchObject({
      declarations: [
        {
          init: {
            type: "ArrayExpression",
            elements: [
              {
                type: "SpreadElement",
                argument: { type: "Identifier", name: "xs" },
              },
              { type: "Literal", value: 1 },
            ],
          },
        },
      ],
    });
    validate(program);
  });

  it("emits a SpreadElement for a spread argument", () => {
    const program = parseScript('"use strict";\nf(...xs);\n', "s.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "CallExpression",
        arguments: [
          {
            type: "SpreadElement",
            argument: { type: "Identifier", name: "xs" },
          },
        ],
      },
    });
    validate(program);
  });

  // A parameter outside the slice is refused alone: the function node
  // survives, which is what lets the decoder say `Parameter` rather than
  // `FunctionDeclaration`. A default is in the slice now, so `Parameter`
  // means a rest parameter.
  it("emits every parameter binding form", () => {
    const program = parseScript(
      '"use strict";\nfunction f(a, b = 1, ...r) {}\nfunction g({ a }) {}\n',
      "pp.js",
    );
    expect(program.body[1]).toMatchObject({
      params: [
        { type: "Identifier", name: "a" },
        {
          type: "AssignmentPattern",
          left: { type: "Identifier", name: "b" },
          right: { type: "Literal", value: 1 },
        },
        { type: "RestElement", argument: { type: "Identifier", name: "r" } },
      ],
    });
    expect(program.body[2]).toMatchObject({
      params: [
        {
          type: "ObjectPattern",
          properties: [
            { type: "Property", value: { type: "Identifier", name: "a" } },
          ],
        },
      ],
    });
    validate(program);
  });

  it("refuses a parameter property as its modifier", () => {
    const program = parseScript(
      '"use strict";\nclass C { constructor(public x) {} }\n',
      "pq.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "ClassDeclaration",
      body: {
        body: [
          {
            type: "MethodDefinition",
            value: {
              params: [{ type: "Unsupported", kind: "PublicKeyword" }],
            },
          },
        ],
      },
    });
    validate(program);
  });

  it("emits a computed key in an object binding pattern", () => {
    const program = parseScript(
      '"use strict";\nfunction f({ [k]: v }) {}\n',
      "ck.js",
    );
    expect(program.body[1]).toMatchObject({
      params: [
        {
          type: "ObjectPattern",
          properties: [
            {
              type: "Property",
              key: { type: "Identifier", name: "k" },
              value: { type: "Identifier", name: "v" },
              computed: true,
              shorthand: false,
            },
          ],
        },
      ],
    });
    validate(program);
  });

  it("emits a nested pattern inside a RestElement", () => {
    const program = parseScript(
      '"use strict";\nconst [...[a, b]] = xs;\n',
      "np.js",
    );
    expect(program.body[1]).toMatchObject({
      declarations: [
        {
          id: {
            type: "ArrayPattern",
            elements: [
              {
                type: "RestElement",
                argument: {
                  type: "ArrayPattern",
                  elements: [
                    { type: "Identifier", name: "a" },
                    { type: "Identifier", name: "b" },
                  ],
                },
              },
            ],
          },
        },
      ],
    });
    validate(program);
  });

  it("emits an ArrayPattern for a destructuring assignment", () => {
    const program = parseScript('"use strict";\n[a, o.p] = xs;\n', "da.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "AssignmentExpression",
        operator: "=",
        left: {
          type: "ArrayPattern",
          elements: [
            { type: "Identifier", name: "a" },
            { type: "MemberExpression", computed: false },
          ],
        },
      },
    });
    validate(program);
  });

  // What an assignment pattern may still not spell. tsc parses the whole
  // left side as a literal, so each of these is a *member* of it that is
  // not a target, and each refuses where it stands.
  it.each([
    ["a private key", "({ #x: a } = o);", "PrivateIdentifier"],
    ["a method", "({ m() {} } = o);", "MethodDeclaration"],
    ["a literal element", "[1] = xs;", "NumericLiteral"],
  ])("refuses %s in an assignment pattern", (_what, source, kind) => {
    const program = parseScript(`"use strict";\n${source}\n`, "ap.js");
    expect(JSON.stringify(program)).toContain(`"kind":"${kind}"`);
    validate(program);
  });

  it("refuses a private property name in a binding pattern", () => {
    const program = parseScript(
      '"use strict";\nfunction f({ #x: a }) {}\n',
      "bb.js",
    );
    expect(JSON.stringify(program)).toContain('"kind":"PrivateIdentifier"');
    validate(program);
  });

  // A BigInt literal crosses as its own node, its value in decimal
  // digits whatever base and separators the source spelled.
  it.each([
    ["decimal", "123n", "123"],
    ["zero", "0n", "0"],
    ["hex", "0x1Fn", "31"],
    ["octal", "0o17n", "15"],
    ["binary", "0b101n", "5"],
    ["separators", "1_000_000n", "1000000"],
    ["past 2^53", "9007199254740993n", "9007199254740993"],
  ])("emits a %s BigInt literal", (_what, source, value) => {
    const program = parseScript(`"use strict";\n${source};\n`, "bi.js");
    expect(program.body[1]).toEqual({
      type: "ExpressionStatement",
      expression: { type: "BigIntLiteral", value, raw: source },
    });
    validate(program);
  });

  // As a property name it is the string key it means (13.2.5.5): ToString
  // of a BigInt has no suffix, so `1n` names the property `"1"`.
  it.each([
    ["an object literal", "({ 0x10n: 2 });"],
    ["a method", "({ 0x10n() {} });"],
    ["an assignment pattern", "({ 0x10n: a } = o);"],
    ["a binding pattern", "function f({ 0x10n: a }) {}"],
    ["a class member", "class C { 0x10n() {} }"],
  ])(
    "emits a BigInt property name in %s as its string key",
    (_what, source) => {
      const program = parseScript(`"use strict";\n${source}\n`, "bk.js");
      const json = JSON.stringify(program);
      expect(json).toContain(
        '"key":{"type":"Literal","value":"16","raw":"0x10n"}',
      );
      expect(json).not.toContain("Unsupported");
      validate(program);
    },
  );

  // `yield` crosses as ESTree's YieldExpression: `argument` is null for a
  // bare `yield`, and `delegate` says whether it is `yield*`.
  const yielded = (source: string): unknown => {
    const program = parseScript(
      `"use strict";\nfunction* g() { ${source} }\n`,
      "y.js",
    );
    validate(program);
    return (program.body[1] as any).body.body[0].expression;
  };

  const ident = (name: string) => ({ type: "Identifier", name });

  it.each([
    [
      "a bare `yield`",
      "yield;",
      { type: "YieldExpression", argument: null, delegate: false },
    ],
    [
      "`yield e`",
      "yield e;",
      { type: "YieldExpression", argument: ident("e"), delegate: false },
    ],
    [
      "`yield* e`",
      "yield* e;",
      { type: "YieldExpression", argument: ident("e"), delegate: true },
    ],
    [
      "a yield nested in a call's arguments",
      "f(a, yield b);",
      {
        type: "CallExpression",
        callee: ident("f"),
        arguments: [
          ident("a"),
          { type: "YieldExpression", argument: ident("b"), delegate: false },
        ],
      },
    ],
    [
      // The parentheses are grouping, as everywhere else.
      "a parenthesized yield",
      "(yield a) + 1;",
      {
        type: "BinaryExpression",
        operator: "+",
        left: {
          type: "YieldExpression",
          argument: ident("a"),
          delegate: false,
        },
        right: { type: "Literal", value: 1, raw: "1" },
      },
    ],
    [
      // What the bridge has no node for is refused where it stands, and
      // the yield around it is kept.
      "a yield of an operand the bridge refuses",
      "yield a?.b;",
      {
        type: "YieldExpression",
        argument: { type: "Unsupported", kind: "PropertyAccessExpression" },
        delegate: false,
      },
    ],
  ])("emits %s", (_what, source, expected) => {
    expect(yielded(source)).toEqual(expected);
  });

  it("emits a yield inside a generator method of a class", () => {
    const program = parseScript(
      '"use strict";\nclass C { *m() { yield 1; yield* this.xs; } }\n',
      "ym.js",
    );
    const method = (program.body[1] as any).body.body[0];
    expect(method).toMatchObject({
      type: "MethodDefinition",
      value: { type: "FunctionExpression", generator: true },
    });
    expect(method.value.body.body.map((s: any) => s.expression)).toEqual([
      {
        type: "YieldExpression",
        argument: { type: "Literal", value: 1, raw: "1" },
        delegate: false,
      },
      {
        type: "YieldExpression",
        argument: {
          type: "MemberExpression",
          object: { type: "ThisExpression" },
          property: ident("xs"),
          computed: false,
        },
        delegate: true,
      },
    ]);
    validate(program);
  });

  it("emits a yield inside a generator method of an object literal", () => {
    const program = parseScript(
      '"use strict";\n({ *m() { const x = yield; return x; } });\n',
      "yo.js",
    );
    const method = (program.body[1] as any).expression.properties[0];
    expect(method).toMatchObject({
      type: "Property",
      method: true,
      value: { type: "FunctionExpression", generator: true },
    });
    expect(method.value.body.body[0].declarations[0].init).toEqual({
      type: "YieldExpression",
      argument: null,
      delegate: false,
    });
    validate(program);
  });

  // Outside a generator, sloppy code's `yield` is an identifier, and stays
  // one.
  it("leaves a sloppy `yield` outside a generator an Identifier", () => {
    const program = parseScript("yield;\n", "yi.js");
    expect(program.body[0]).toEqual({
      type: "ExpressionStatement",
      expression: ident("yield"),
    });
    validate(program);
  });

  it("emits every element form of an assignment pattern", () => {
    const program = parseScript(
      '"use strict";\n[a, , b = 1, ...rest] = xs;\n',
      "ae.js",
    );
    expect(program.body[1]).toMatchObject({
      expression: {
        left: {
          type: "ArrayPattern",
          elements: [
            { type: "Identifier", name: "a" },
            null,
            {
              type: "AssignmentPattern",
              left: { type: "Identifier", name: "b" },
              right: { type: "Literal", value: 1 },
            },
            {
              type: "RestElement",
              argument: { type: "Identifier", name: "rest" },
            },
          ],
        },
      },
    });
    validate(program);
  });

  it("emits a keyed and a nested target in an assignment pattern", () => {
    const program = parseScript(
      '"use strict";\n({ a: o.p, b: [c] } = q);\n',
      "an.js",
    );
    expect(program.body[1]).toMatchObject({
      expression: {
        left: {
          type: "ObjectPattern",
          properties: [
            {
              type: "Property",
              key: { type: "Identifier", name: "a" },
              value: { type: "MemberExpression" },
              shorthand: false,
            },
            {
              type: "Property",
              key: { type: "Identifier", name: "b" },
              value: { type: "ArrayPattern" },
            },
          ],
        },
      },
    });
    validate(program);
  });

  it("emits a destructuring for-of head with a nested pattern", () => {
    const program = parseScript(
      '"use strict";\nfor ([a, ...{ length: n }] of xs) ;\n',
      "fh.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "ForOfStatement",
      left: {
        type: "ArrayPattern",
        elements: [
          { type: "Identifier", name: "a" },
          { type: "RestElement", argument: { type: "ObjectPattern" } },
        ],
      },
    });
    validate(program);
  });

  it("emits an ObjectPattern with a rest and a defaulted shorthand", () => {
    const program = parseScript(
      '"use strict";\n({ a = 1, ...rest } = o);\n',
      "op.js",
    );
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "AssignmentExpression",
        left: {
          type: "ObjectPattern",
          properties: [
            {
              type: "Property",
              shorthand: true,
              value: {
                type: "AssignmentPattern",
                left: { type: "Identifier", name: "a" },
                right: { type: "Literal", value: 1 },
              },
            },
            {
              type: "RestElement",
              argument: { type: "Identifier", name: "rest" },
            },
          ],
        },
      },
    });
    validate(program);
  });

  // A binding pattern *with* a default leaves the slice whole: the schema
  // gives an AssignmentPattern an Identifier `left`, so there is nowhere
  // for the pattern to go.
  it("emits a defaulted binding pattern as an AssignmentPattern", () => {
    const program = parseScript(
      '"use strict";\nfunction f({ a } = {}) {}\n',
      "dp.js",
    );
    expect(program.body[1]).toMatchObject({
      params: [
        {
          type: "AssignmentPattern",
          left: { type: "ObjectPattern" },
          right: { type: "ObjectExpression", properties: [] },
        },
      ],
    });
    validate(program);
  });

  // Every function form takes a default, not only a declaration.
  it("gives an arrow and a constructor the same AssignmentPattern", () => {
    const program = parseScript(
      '"use strict";\nconst f = (x = 1) => x;\nclass A { constructor(x = 0) {} }\n',
      "dd.js",
    );
    const pattern = {
      type: "AssignmentPattern",
      left: { type: "Identifier", name: "x" },
    };
    expect(program.body[1]).toMatchObject({
      declarations: [{ init: { params: [pattern] } }],
    });
    expect(program.body[2]).toMatchObject({
      body: { body: [{ value: { params: [pattern] } }] },
    });
    validate(program);
  });

  // A template with no substitutions is a node kind of its own in tsc and
  // an ordinary `TemplateLiteral` here: one quasi, no expressions.
  it("emits a substitution-free template as a TemplateLiteral", () => {
    const program = parseScript('"use strict";\n`x`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "TemplateLiteral",
        quasis: [
          {
            type: "TemplateElement",
            value: { cooked: "x", raw: "x" },
            tail: true,
          },
        ],
        expressions: [],
      },
    });
    validate(program);
  });

  it("emits a template's quasis one longer than its expressions", () => {
    const program = parseScript('"use strict";\n`a${1}b`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "TemplateLiteral",
        quasis: [
          { value: { cooked: "a", raw: "a" }, tail: false },
          { value: { cooked: "b", raw: "b" }, tail: true },
        ],
        expressions: [{ type: "Literal", value: 1 }],
      },
    });
    validate(program);
  });

  // The cooked value is the escape resolved; the raw value is the source.
  it("gives a template piece both its cooked and its raw text", () => {
    const program = parseScript('"use strict";\n`\\n`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        quasis: [{ value: { cooked: "\n", raw: "\\n" } }],
      },
    });
    validate(program);
  });

  // TRV normalizes both line-terminator spellings to `<LF>`; tsc's
  // `rawText` does not, so the bridge does.
  it("normalizes a CRLF inside a template's raw text", () => {
    const program = parseScript('"use strict";\n`line\r\ncont`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        quasis: [{ value: { cooked: "line\ncont", raw: "line\ncont" } }],
      },
    });
    validate(program);
  });

  // An escape the cooked grammar refuses is a parse error in an untagged
  // template and a null cooked value under a tag.
  it("gives a tagged template a null cooked value for an invalid escape", () => {
    const program = parseScript('"use strict";\ntag`\\unicode`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "TaggedTemplateExpression",
        tag: { type: "Identifier", name: "tag" },
        quasi: {
          type: "TemplateLiteral",
          quasis: [{ value: { cooked: null, raw: "\\unicode" } }],
        },
      },
    });
    validate(program);
  });

  it("refuses an invalid escape in an untagged template", () => {
    expect(() => parseScript('"use strict";\n`\\unicode`;\n', "tp.js")).toThrow(
      ParseError,
    );
  });

  it("gives a member tag a MemberExpression", () => {
    const program = parseScript('"use strict";\no.m`r`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "TaggedTemplateExpression",
        tag: {
          type: "MemberExpression",
          object: { type: "Identifier", name: "o" },
          property: { type: "Identifier", name: "m" },
          computed: false,
        },
      },
    });
    validate(program);
  });

  // `new tag`x`` is a `new` whose callee is the tagged node, not a tag
  // applied to a `new`.
  it("puts a tagged template under a NewExpression's callee", () => {
    const program = parseScript('"use strict";\nnew tag`x`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "NewExpression",
        callee: { type: "TaggedTemplateExpression" },
        arguments: [],
      },
    });
    validate(program);
  });

  it("nests a chained tagged template", () => {
    const program = parseScript('"use strict";\ntag`a``b`;\n', "tp.js");
    expect(program.body[1]).toMatchObject({
      expression: {
        type: "TaggedTemplateExpression",
        tag: {
          type: "TaggedTemplateExpression",
          tag: { type: "Identifier", name: "tag" },
          quasi: { quasis: [{ value: { raw: "a" } }] },
        },
        quasi: { quasis: [{ value: { raw: "b" } }] },
      },
    });
    validate(program);
  });

  // The schema admits every assignment and binary operator so the Lean
  // decoder is the one that names what it will not evaluate.
  it("writes an operator outside the slice rather than refusing it", () => {
    const program = parseScript(
      '"use strict";\nlet n = 0;\nn += 1;\nn == 1;\n',
      "o.js",
    );
    expect(program.body[2]).toMatchObject({
      expression: { type: "AssignmentExpression", operator: "+=" },
    });
    expect(program.body[3]).toMatchObject({
      expression: { type: "BinaryExpression", operator: "==" },
    });
    validate(program);
  });

  it("admits var, leaving the refusal to the decoder", () => {
    const program = parseScript('"use strict";\nvar x = 1;\n', "v.js");
    expect(program.body[1]).toMatchObject({
      type: "VariableDeclaration",
      kind: "var",
    });
    validate(program);
  });

  // Parentheses are the parse's business: the tree already says what they
  // grouped, and the schema has no node for them.
  it("drops parentheses", () => {
    const program = parseScript('"use strict";\n(1 + 2) * 3;\n', "p.js");
    expect(program.body[1]).toEqual({
      type: "ExpressionStatement",
      expression: {
        type: "BinaryExpression",
        operator: "*",
        left: {
          type: "BinaryExpression",
          operator: "+",
          left: { type: "Literal", value: 1, raw: "1" },
          right: { type: "Literal", value: 2, raw: "2" },
        },
        right: { type: "Literal", value: 3, raw: "3" },
      },
    });
  });

  // tsc normalizes a literal's value; `raw` keeps what the source wrote,
  // which is what #388 and the bigint slice will need.
  it("keeps a literal's source text beside its value", () => {
    const program = parseScript('"use strict";\n0x1f;\n1_000;\n', "n.js");
    expect(program.body[1]).toMatchObject({
      expression: { type: "Literal", value: 31, raw: "0x1f" },
    });
    expect(program.body[2]).toMatchObject({
      expression: { type: "Literal", value: 1000, raw: "1_000" },
    });
  });

  // `let x;` binds undefined, and the schema's `init` is null for it.
  it("gives a declarator with no initializer a null init", () => {
    const program = parseScript('"use strict";\nlet x;\n', "i.js");
    expect(program.body[1]).toEqual({
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          type: "VariableDeclarator",
          id: { type: "Identifier", name: "x" },
          init: null,
        },
      ],
    });
  });

  it("leaves a statement outside the slice whole, naming its kind", () => {
    const program = parseScript('"use strict";\nwith (o) {}\n', "f.js");
    expect(program.body[1]).toEqual({
      type: "Unsupported",
      kind: "WithStatement",
    });
  });

  // `++` and `--` are the only operators tsc's postfix node carries, and
  // the prefix node shares them with the ordinary unary operators, so the
  // two spellings differ only in `prefix`.
  it.each([
    ["i++", "++", false],
    ["i--", "--", false],
    ["++i", "++", true],
    ["--i", "--", true],
  ])("maps %s to an UpdateExpression", (source, operator, prefix) => {
    const program = parseScript(`"use strict";\n${source};\n`, "u.js");
    expect(program.body[1]).toEqual({
      type: "ExpressionStatement",
      expression: {
        type: "UpdateExpression",
        operator,
        argument: { type: "Identifier", name: "i" },
        prefix,
      },
    });
    validate(program);
  });

  // Every other prefix operator is an ordinary UnaryExpression, which is
  // what keeps `-x` and `--x` apart.
  it("leaves the other prefix operators a UnaryExpression", () => {
    const program = parseScript('"use strict";\n-i;\n', "n.js");
    expect(program.body[1]).toMatchObject({
      expression: { type: "UnaryExpression", operator: "-", prefix: true },
    });
  });

  // tsc gives `void` a node of its own, as it does `typeof`; ESTree
  // spells both as unary operators.
  it("maps void to a UnaryExpression", () => {
    const program = parseScript('"use strict";\nvoid x;\n', "v.js");
    expect(program.body[1]).toEqual({
      type: "ExpressionStatement",
      expression: {
        type: "UnaryExpression",
        operator: "void",
        argument: { type: "Identifier", name: "x" },
        prefix: true,
      },
    });
    validate(program);
  });

  it("gives an empty for head three nulls and an EmptyStatement body", () => {
    const program = parseScript('"use strict";\nfor (;;) ;\n', "e.js");
    expect(program.body[1]).toEqual({
      type: "ForStatement",
      init: null,
      test: null,
      update: null,
      body: { type: "EmptyStatement" },
    });
    validate(program);
  });

  it("keeps every declarator of a for head", () => {
    const program = parseScript(
      '"use strict";\nfor (var i = 0, j = 1; i < j; i++) {}\n',
      "h.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "ForStatement",
      init: {
        type: "VariableDeclaration",
        kind: "var",
        declarations: [
          { id: { type: "Identifier", name: "i" } },
          { id: { type: "Identifier", name: "j" } },
        ],
      },
    });
    validate(program);
  });

  // A pattern in the head is refused where it stands, so the loop around
  // it still reaches the Lean decoder and the refusal names the pattern.
  it("emits a destructuring for head as a declaration", () => {
    const program = parseScript(
      '"use strict";\nconst xs = [1];\nfor (const [a] = xs; ; ) {}\n',
      "p.js",
    );
    expect(program.body[2]).toMatchObject({
      type: "ForStatement",
      init: {
        type: "VariableDeclaration",
        declarations: [{ id: { type: "ArrayPattern" } }],
      },
    });
    validate(program);
  });

  // An expression head is not a declaration, and carries no `kind`.
  it("takes an expression for head as an expression", () => {
    const program = parseScript('"use strict";\nfor (i = 0; ; ) {}\n', "x.js");
    expect(program.body[1]).toMatchObject({
      type: "ForStatement",
      init: { type: "AssignmentExpression", operator: "=" },
    });
    validate(program);
  });

  it("preserves clause order, default included", () => {
    const program = parseScript(
      '"use strict";\nswitch (x) { case 1: a(); default: b(); case 2: break; }\n',
      "s.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "SwitchStatement",
      discriminant: { type: "Identifier", name: "x" },
      cases: [
        { type: "SwitchCase", test: { type: "Literal", value: 1 } },
        { type: "SwitchCase", test: null },
        { type: "SwitchCase", test: { type: "Literal", value: 2 } },
      ],
    });
    validate(program);
  });

  // The three head forms a `for`-`of` may take, and the one modifier it
  // may not: `for await` is async iteration, which is outside the epic.
  it.each([
    ["for (const v of xs) ;", { type: "VariableDeclaration", kind: "const" }],
    ["for (x of xs) ;", { type: "Identifier", name: "x" }],
    ["for ([a, b] of xs) ;", { type: "ArrayPattern" }],
    ["for ({ a } of xs) ;", { type: "ObjectPattern" }],
  ])("emits a ForOfStatement for %s", (source, left) => {
    const program = parseScript(`"use strict";\n${source}\n`, "l.js");
    expect(program.body[1]).toMatchObject({
      type: "ForOfStatement",
      left,
      right: { type: "Identifier", name: "xs" },
      await: false,
    });
    validate(program);
  });

  it("refuses for await as the AwaitKeyword", () => {
    const program = parseScript(
      '"use strict";\nasync function f() { for await (const v of xs) ; }\n',
      "la.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "FunctionDeclaration",
      async: true,
      body: {
        body: [{ type: "Unsupported", kind: "AwaitKeyword" }],
      },
    });
    validate(program);
  });

  // `do`/`while` is in the slice: the body comes first, as it does in
  // the source.
  it("emits a DoWhileStatement with the body ahead of the test", () => {
    const program = parseScript(
      '"use strict";\ndo { x++; } while (x < 3);\n',
      "d.js",
    );
    expect(program.body[1]).toMatchObject({
      type: "DoWhileStatement",
      body: { type: "BlockStatement" },
      test: { type: "BinaryExpression", operator: "<" },
    });
    validate(program);
  });

  // `for`-`in`'s four head shapes. A declaration head keeps the
  // declarator list the Lean decoder then insists has exactly one entry
  // with no initializer; an assignment target is an ordinary expression.
  it.each([
    ["for (var k in o) ;", { type: "VariableDeclaration", kind: "var" }],
    ["for (const k in o) ;", { type: "VariableDeclaration", kind: "const" }],
    ["for (k in o) ;", { type: "Identifier", name: "k" }],
    ["for (o.p in q) ;", { type: "MemberExpression", computed: false }],
  ])("emits %s as a ForInStatement", (source, left) => {
    const program = parseScript(`"use strict";\n${source}\n`, "l.js");
    const stmt = program.body[1] as { type: string; left: unknown };
    expect(stmt.type).toBe("ForInStatement");
    expect(stmt.left).toMatchObject(left);
    validate(program);
  });

  // `delete` is a UnaryExpression here, as ESTree has it; the Lean AST
  // gives it a node of its own because it takes a reference.
  it.each(["delete o.x;", "delete o[k];"])("emits %s as delete", (source) => {
    const program = parseScript(`"use strict";\n${source}\n`, "l.js");
    expect(program.body[1]).toMatchObject({
      type: "ExpressionStatement",
      expression: { type: "UnaryExpression", operator: "delete", prefix: true },
    });
    validate(program);
  });

  it("emits `in` as a BinaryExpression", () => {
    const program = parseScript('"use strict";\n"a" in o;\n', "i.js");
    expect(program.body[1]).toMatchObject({
      type: "ExpressionStatement",
      expression: { type: "BinaryExpression", operator: "in" },
    });
    validate(program);
  });

  it("rejects a ForInStatement whose left is a literal", () => {
    expect(() =>
      validate({
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ForInStatement",
            left: { type: "Literal", value: 1 },
            right: { type: "Identifier", name: "o" },
            body: { type: "EmptyStatement" },
          },
        ],
      }),
    ).toThrow();
  });

  // A destructuring binding is not an Identifier, and the schema's `id`
  // is one: the declaration leaves the slice as a whole, not piecewise.
  it("emits a destructuring declaration as a pattern declarator", () => {
    const program = parseScript(
      '"use strict";\nlet o = 1;\nlet [a, , b] = o;\n',
      "d.js",
    );
    expect(program.body[2]).toMatchObject({
      type: "VariableDeclaration",
      kind: "let",
      declarations: [
        {
          id: {
            type: "ArrayPattern",
            elements: [
              { type: "Identifier", name: "a" },
              null,
              { type: "Identifier", name: "b" },
            ],
          },
          init: { type: "Identifier", name: "o" },
        },
      ],
    });
    validate(program);
  });

  // A program that does not parse never reaches the evaluator: this and
  // an early error (`early-errors.test.ts`) are the inputs the bridge
  // refuses outright.
  it("throws a ParseError naming the position of a syntax error", () => {
    expect(() => parseScript('"use strict";\nlet = ;\n', "bad.js")).toThrow(
      ParseError,
    );
    expect(() => parseScript('"use strict";\nlet = ;\n', "bad.js")).toThrow(
      /bad\.js:2:/,
    );
  });
});

describe("the schema as the seam", () => {
  const ok = JSON.parse(read("numeric-loop.estree.json"));

  it("accepts a document the bridge produced", () => {
    validate(ok);
  });

  // These are the shapes a broken producer sends. The Lean decoder
  // refuses each of them too — thales's `Test/Tarski/DecodeTest.lean` is the
  // other half — but the schema is what says the document is off-contract
  // before anyone decodes it.
  const rejected: [string, unknown][] = [
    [
      "a BinaryExpression missing its right operand",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "BinaryExpression",
              operator: "+",
              left: { type: "Literal", value: 1, raw: "1" },
            },
          },
        ],
      },
    ],
    [
      "a node carrying a source position",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "Literal",
              value: 1,
              raw: "1",
              start: 0,
              end: 1,
            },
          },
        ],
      },
    ],
    ["a module", { type: "Program", sourceType: "module", body: [] }],
    [
      "an Unsupported node with no kind",
      {
        type: "Program",
        sourceType: "script",
        body: [{ type: "Unsupported" }],
      },
    ],
    [
      "a declaration with no declarators",
      {
        type: "Program",
        sourceType: "script",
        body: [{ type: "VariableDeclaration", kind: "let", declarations: [] }],
      },
    ],
    [
      "a Property with a kind outside the three",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "ObjectExpression",
              properties: [
                {
                  type: "Property",
                  key: { type: "Identifier", name: "a" },
                  value: { type: "Literal", value: 1, raw: "1" },
                  kind: "accessor",
                  computed: false,
                  shorthand: false,
                  method: false,
                },
              ],
            },
          },
        ],
      },
    ],
    [
      "a TemplateElement with no raw text",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "TemplateLiteral",
              quasis: [
                {
                  type: "TemplateElement",
                  value: { cooked: "x" },
                  tail: true,
                },
              ],
              expressions: [],
            },
          },
        ],
      },
    ],
    [
      "a TryStatement missing handler",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "TryStatement",
            block: { type: "BlockStatement", body: [] },
            finalizer: { type: "BlockStatement", body: [] },
          },
        ],
      },
    ],
    [
      "a CatchClause whose param is a string",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "TryStatement",
            block: { type: "BlockStatement", body: [] },
            handler: {
              type: "CatchClause",
              param: "e",
              body: { type: "BlockStatement", body: [] },
            },
            finalizer: null,
          },
        ],
      },
    ],
    [
      "a BreakStatement missing label",
      {
        type: "Program",
        sourceType: "script",
        body: [{ type: "BreakStatement" }],
      },
    ],
    [
      "an ArrayExpression with no elements field",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: { type: "ArrayExpression" },
          },
        ],
      },
    ],
    [
      "a MethodDefinition with a computed key",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ClassDeclaration",
            id: { type: "Identifier", name: "A" },
            superClass: null,
            body: {
              type: "ClassBody",
              body: [
                {
                  type: "MethodDefinition",
                  key: { type: "Identifier", name: "m" },
                  value: {
                    type: "FunctionExpression",
                    id: null,
                    params: [],
                    body: { type: "BlockStatement", body: [] },
                    async: false,
                    generator: false,
                  },
                  kind: "method",
                  computed: true,
                  static: false,
                },
              ],
            },
          },
        ],
      },
    ],
    [
      "a Super as a call argument",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "CallExpression",
              callee: { type: "Identifier", name: "f" },
              arguments: [{ type: "Super" }],
            },
          },
        ],
      },
    ],
    [
      "a YieldExpression with no delegate flag",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: { type: "YieldExpression", argument: null },
          },
        ],
      },
    ],
    [
      "a PrivateIdentifier as a CallExpression callee",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "CallExpression",
              callee: { type: "PrivateIdentifier", name: "x" },
              arguments: [],
            },
          },
        ],
      },
    ],
    [
      "a CallExpression with no arguments field",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "ExpressionStatement",
            expression: {
              type: "CallExpression",
              callee: { type: "Identifier", name: "f" },
            },
          },
        ],
      },
    ],
    [
      "an AssignmentPattern as a Statement",
      {
        type: "Program",
        sourceType: "script",
        body: [
          {
            type: "AssignmentPattern",
            left: { type: "Identifier", name: "x" },
            right: { type: "Literal", value: 1, raw: "1" },
          },
        ],
      },
    ],
  ];

  for (const [what, document] of rejected) {
    it(`rejects ${what}`, () => {
      expect(() => validate(document)).toThrow();
    });
  }
});
