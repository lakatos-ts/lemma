// Early errors tsc's parser does not report. JavaScript refuses a script
// that spells `new.target`, `super()`, or `super.x` where the enclosing
// function cannot have one, before any of it runs; tsc leaves all three to
// its checker, which the bridge does not run. The same goes for a jump
// with no target: a `return` outside a function, a `break` or `continue`
// with nothing to leave or repeat, and a label that is not in scope or is
// declared twice, and for a private name, `o.#x` or `#x in o`, that no
// enclosing class declares, or that one class body declares twice; for a
// `delete` whose operand is a private member, `delete o.#x`; and for a
// class member named `#constructor`. A class body has names of its own
// that are taken: a field may not be named `constructor`, nothing static
// may be named `prototype`, and the constructor may not be an accessor, a
// generator, or an async method, nor be declared twice. And strict code
// may not use `yield`, `let`, `static`, or one of the six other words it
// reserves as an identifier: tsc refuses those in its binder, which the
// bridge does not run either. This pass walks the tsc tree once, tracking
// what the current position may spell, where it may jump, which private
// names are in scope, and whether the code is strict, and throws a
// `ParseError` at the first one that is not allowed.
//
// It runs over the whole tree, including what the lowering replaces with
// `Unsupported`: a script that is a `SyntaxError` is one wherever the
// offending construct sits.
//
// `import` and `export` declarations are a module's, and a script that
// spells one is refused too, but only when the caller says the text is a
// script its author wrote. The other text that reaches the bridge is a
// TypeScript module with its types stripped (`strip-types.ts`), whose
// `import`s are left for the lowering to name.

import ts from "typescript";
import { parseErrorAt } from "./parse-error.js";

/** What the current position may spell. */
interface Allowed {
  newTarget: boolean;
  superCall: boolean;
  superProperty: boolean;
}

/** Global code, and so an arrow function at the top level too. */
const SCRIPT: Allowed = {
  newTarget: false,
  superCall: false,
  superProperty: false,
};

/** A function declaration or expression: it has a `new.target` and no
 * home object. */
const FUNCTION: Allowed = {
  newTarget: true,
  superCall: false,
  superProperty: false,
};

/** A method, getter, or setter of a class or an object literal; a
 * constructor of a class with no `extends`; a field initializer; a static
 * block. Each has a home object and none may call `super`. */
const METHOD: Allowed = {
  newTarget: true,
  superCall: false,
  superProperty: true,
};

/** The constructor of a class with an `extends` clause. */
const DERIVED_CONSTRUCTOR: Allowed = {
  newTarget: true,
  superCall: true,
  superProperty: true,
};

/** Where the current position may jump. A function body starts one of
 * these afresh: no jump crosses a function. */
interface Jumps {
  /** Inside a function body. */
  return: boolean;
  /** Inside a loop or a `switch`: an unlabeled `break` has a target. */
  break: boolean;
  /** Inside a loop: an unlabeled `continue` has a target. */
  continue: boolean;
  /** The labels in scope, each with whether it labels a loop, which is
   * what a `continue` to it needs. */
  labels: ReadonlyMap<string, boolean>;
}

const NO_LABELS: ReadonlyMap<string, boolean> = new Map();

/** Global code. A class static block is the same: it is no function body,
 * so it has no `return`, and no jump leaves it. */
const NO_JUMPS: Jumps = {
  return: false,
  break: false,
  continue: false,
  labels: NO_LABELS,
};

/** A function body, an arrow function's included. */
const FUNCTION_BODY: Jumps = { ...NO_JUMPS, return: true };

/** The statement a run of labels ends in: `a: b: while (c) {}` labels the
 * loop twice. */
function labeled(node: ts.LabeledStatement): ts.Statement {
  let statement = node.statement;
  while (ts.isLabeledStatement(statement)) statement = statement.statement;
  return statement;
}

/** No class encloses global code, so it has no private names. A class
 * body adds the ones its members declare and nothing takes any away: a
 * function inside a class may spell the class's names, and so may a class
 * inside it. */
const NO_PRIVATE_NAMES: ReadonlySet<string> = new Set();

/** The private names in scope in the body of `node`: those in scope
 * around it and the ones its members declare, wherever in the body the
 * member is. */
function privateNamesIn(
  node: ts.ClassLikeDeclaration,
  outer: ReadonlySet<string>,
): ReadonlySet<string> {
  const names = new Set(outer);
  for (const member of node.members) {
    if (member.name !== undefined && ts.isPrivateIdentifier(member.name)) {
      names.add(member.name.text);
    }
  }
  return names;
}

/** The members of `node` that declare a private name the body has
 * already declared, each with why it may not. One name may be declared
 * twice only as a getter and a setter that are both static or both not;
 * every other second declaration, and any third, is a duplicate. */
function duplicatePrivateNames(
  node: ts.ClassLikeDeclaration,
): Map<ts.Node, string> {
  /** What has declared each name so far: `pair` once a getter and a
   * setter both have. */
  const seen = new Map<
    string,
    { kind: "get" | "set" | "other" | "pair"; isStatic: boolean }
  >();
  const duplicates = new Map<ts.Node, string>();
  for (const member of node.members) {
    const name = member.name;
    if (name === undefined || !ts.isPrivateIdentifier(name)) continue;
    const kind = ts.isGetAccessorDeclaration(member)
      ? "get"
      : ts.isSetAccessorDeclaration(member)
        ? "set"
        : "other";
    const first = seen.get(name.text);
    if (first === undefined) {
      seen.set(name.text, { kind, isStatic: isStatic(member) });
    } else if (first.isStatic !== isStatic(member)) {
      duplicates.set(
        name,
        `Duplicate identifier '${name.text}'. Static and instance elements cannot share the same private name.`,
      );
    } else if (
      (first.kind === "get" && kind === "set") ||
      (first.kind === "set" && kind === "get")
    ) {
      first.kind = "pair";
    } else {
      duplicates.set(name, `Duplicate identifier '${name.text}'.`);
    }
  }
  return duplicates;
}

/** The name `member` declares, when it is one the rules for a class body
 * compare: an identifier's or a string's, with its escapes read. A
 * computed key names nothing until it runs, and neither a private name
 * nor a number spells `constructor` or `prototype`. */
function propertyName(member: ts.ClassElement): string | undefined {
  const name = member.name;
  return name !== undefined &&
    (ts.isIdentifier(name) || ts.isStringLiteral(name))
    ? name.text
    : undefined;
}

/** The constructors of `node` after its first, none of which it may
 * have. One with no body is a TypeScript overload and declares nothing. */
function extraConstructors(
  node: ts.ClassLikeDeclaration,
): ts.ConstructorDeclaration[] {
  return node.members
    .filter(isConstructor)
    .filter((member) => member.body !== undefined)
    .slice(1);
}

/** `node` with the parentheses around it taken off: `((o.#x))` is
 * `o.#x`. */
function unparenthesized(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

/** Whether `statements` open with a directive prologue that holds
 * `"use strict"`. A directive is a statement that is nothing but a string
 * literal, and this one is spelled exactly so: an escape in it, or
 * parentheses around it, make it some other statement. */
function hasUseStrict(
  statements: readonly ts.Statement[],
  sf: ts.SourceFile,
): boolean {
  for (const statement of statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    ) {
      return false;
    }
    const literal = statement.expression;
    const spelled = sf.text.slice(literal.getStart(sf) + 1, literal.end - 1);
    if (spelled === "use strict") return true;
  }
  return false;
}

/** Whether `node` makes the code it holds strict, when what encloses it
 * is not. A class is strict throughout, its name and its `extends`
 * expression included. A function whose body opens with the directive is
 * strict from its name and its parameters on, which is why this is asked
 * of the function and not of its body. */
function startsStrictCode(node: ts.Node, sf: ts.SourceFile): boolean {
  if (ts.isClassLike(node)) return true;
  if (ts.isSourceFile(node)) return hasUseStrict(node.statements, sf);
  if (!ts.isFunctionLike(node)) return false;
  const body = (node as { body?: ts.Node }).body;
  return (
    body !== undefined && ts.isBlock(body) && hasUseStrict(body.statements, sf)
  );
}

/** Whether `node` is one of the words strict code reserves: `implements`,
 * `interface`, `let`, `package`, `private`, `protected`, `public`,
 * `static`, and `yield`. An escape in it changes nothing: `l\u0065t` is
 * `let`. */
function isStrictReservedWord(node: ts.Identifier): boolean {
  const keyword = ts.identifierToKeywordKind(node);
  return (
    keyword !== undefined &&
    keyword >= ts.SyntaxKind.FirstFutureReservedWord &&
    keyword <= ts.SyntaxKind.LastFutureReservedWord
  );
}

/** Whether `node` is a name and no identifier: a property's, where any
 * word may stand. What is left is a reference, a binding, or a label.
 * This is the test tsc's binder makes (`isIdentifierName`), less the
 * parents only TypeScript and JSX have. */
function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (
    ts.isPropertyAccessExpression(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent)
  ) {
    return parent.name === node;
  }
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) {
    return parent.propertyName === node;
  }
  return ts.isExportSpecifier(parent);
}

/** How a script's author asked for module syntax to be treated. */
export type ModuleSyntax = "refused" | "lowered";

function isDerived(node: ts.ClassLikeDeclaration): boolean {
  return (node.heritageClauses ?? []).some(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
  );
}

function isStatic(member: ts.ClassElement): boolean {
  return (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0;
}

/** Whether `node` is its class's constructor. tsc parses
 * `static constructor() {}` as a constructor that has a modifier, and
 * JavaScript has it as a static method of that name, which is no
 * constructor. */
function isConstructor(node: ts.Node): node is ts.ConstructorDeclaration {
  return ts.isConstructorDeclaration(node) && !isStatic(node);
}

/** Throw a `ParseError` for the first construct in `sf` that stands
 * where JavaScript does not allow it: `new.target`, `super()`, `super.x`,
 * a jump with no target, a label declared twice, a private name no
 * enclosing class declares or one class body declares twice, a `delete`
 * of a private member, a member named `#constructor`, a field named
 * `constructor`, a static member named `prototype`, a constructor that is
 * an accessor, a generator, or an async method, a second constructor,
 * a word strict code reserves used as an identifier in strict code, and,
 * when `moduleSyntax` is `refused`, an `import` or `export`
 * declaration.
 * `fileName` names the source in the error. */
export function checkEarlyErrors(
  sf: ts.SourceFile,
  fileName: string,
  moduleSyntax: ModuleSyntax = "lowered",
): void {
  const refuse = (node: ts.Node, message: string): never => {
    throw parseErrorAt(sf, fileName, node.getStart(sf), message);
  };

  /** The second declarations of a private name, and the second
   * constructors, in the class bodies entered so far. Each is refused
   * when the walk reaches it, and not when its class is entered, so that
   * the first offender in source order is the one reported. */
  const duplicates = new Map<ts.Node, string>();

  /** The names a class body may not give `member`. An object literal has
   * no such rules, so its members do not come here. */
  const classMember = (member: ts.ClassElement): void => {
    const name = propertyName(member);
    if (name === "constructor" && ts.isPropertyDeclaration(member)) {
      refuse(member.name, "Classes may not have a field named 'constructor'.");
    }
    if (name === "prototype" && isStatic(member)) {
      refuse(
        member.name!,
        "Classes may not have a static property named 'prototype'.",
      );
    }
    // tsc parses `constructor() {}` and `async constructor() {}` as
    // constructors, which have no name. A field was refused above, so
    // what is left under the name is an accessor or a generator, async
    // or not.
    if (name === "constructor" && !isStatic(member)) {
      refuse(
        member.name!,
        ts.isGetAccessorDeclaration(member) ||
          ts.isSetAccessorDeclaration(member)
          ? "Class constructor may not be an accessor."
          : "Class constructor may not be a generator.",
      );
    }
    if (isConstructor(member)) {
      const async = (member.modifiers ?? []).find(
        (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
      );
      if (async !== undefined) {
        refuse(
          async,
          "'async' modifier cannot appear on a constructor declaration.",
        );
      }
    }
  };

  /** The jump rules at `node`, and where its children may jump. */
  const jump = (node: ts.Node, jumps: Jumps): Jumps => {
    if (ts.isReturnStatement(node)) {
      if (!jumps.return) {
        refuse(
          node,
          "A 'return' statement can only be used within a function body.",
        );
      }
      return jumps;
    }
    if (ts.isBreakStatement(node)) {
      if (node.label === undefined) {
        if (!jumps.break) {
          refuse(
            node,
            "A 'break' statement can only be used within an enclosing iteration or switch statement.",
          );
        }
      } else if (!jumps.labels.has(node.label.text)) {
        refuse(
          node,
          "A 'break' statement can only jump to a label of an enclosing statement.",
        );
      }
      return jumps;
    }
    if (ts.isContinueStatement(node)) {
      if (node.label === undefined) {
        if (!jumps.continue) {
          refuse(
            node,
            "A 'continue' statement can only be used within an enclosing iteration statement.",
          );
        }
      } else if (jumps.labels.get(node.label.text) !== true) {
        refuse(
          node,
          "A 'continue' statement can only jump to a label of an enclosing iteration statement.",
        );
      }
      return jumps;
    }
    if (ts.isLabeledStatement(node)) {
      const name = node.label.text;
      if (jumps.labels.has(name)) refuse(node, `Duplicate label '${name}'.`);
      const loop = ts.isIterationStatement(labeled(node), false);
      return { ...jumps, labels: new Map(jumps.labels).set(name, loop) };
    }
    if (ts.isIterationStatement(node, false)) {
      return { ...jumps, break: true, continue: true };
    }
    if (ts.isSwitchStatement(node)) return { ...jumps, break: true };
    // A parameter default and a computed key are expressions, and the
    // only statements an expression holds are inside a function or a
    // static block of its own, so one answer serves the whole node.
    if (ts.isFunctionLike(node)) return FUNCTION_BODY;
    if (ts.isClassStaticBlockDeclaration(node)) return NO_JUMPS;
    return jumps;
  };

  const check = (
    node: ts.Node,
    allowed: Allowed,
    outer: Jumps,
    names: ReadonlySet<string>,
    enclosingStrict: boolean,
  ): void => {
    const strict = enclosingStrict || startsStrictCode(node, sf);
    if (strict) {
      // The label of a jump is looked at here and not when the walk
      // reaches it, so that a reserved one is what `break yield;` is
      // refused for, and not the label it does not have.
      const word = ts.isIdentifier(node)
        ? node
        : ts.isBreakOrContinueStatement(node)
          ? node.label
          : undefined;
      if (
        word !== undefined &&
        isStrictReservedWord(word) &&
        !isPropertyName(word)
      ) {
        refuse(
          word,
          `Identifier expected. '${word.text}' is a reserved word in strict mode.`,
        );
      }
    }
    if (moduleSyntax === "refused") {
      if (ts.isImportDeclaration(node)) {
        refuse(node, "An 'import' declaration can only be used in a module.");
      }
      if (
        ts.isExportDeclaration(node) ||
        ts.isExportAssignment(node) ||
        ((node as { modifiers?: readonly ts.Node[] }).modifiers ?? []).some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        refuse(node, "An 'export' declaration can only be used in a module.");
      }
    }
    const jumps = jump(node, outer);
    if (
      ts.isMetaProperty(node) &&
      node.keywordToken === ts.SyntaxKind.NewKeyword &&
      !allowed.newTarget
    ) {
      refuse(
        node,
        "'new.target' is only allowed in a function that is not an arrow function, a field initializer, or a static block.",
      );
    }
    if (node.kind === ts.SyntaxKind.SuperKeyword) {
      // The parser refuses a `super` that is neither called nor accessed,
      // so these two are the only parents it has.
      const parent = node.parent;
      if (ts.isCallExpression(parent) && parent.expression === node) {
        if (!allowed.superCall) {
          refuse(
            node,
            "'super()' is only allowed in the constructor of a class with an 'extends' clause.",
          );
        }
      } else if (!allowed.superProperty) {
        refuse(
          node,
          "A 'super' property access is only allowed in a method, an accessor, a constructor, a field initializer, or a static block.",
        );
      }
      return;
    }
    // A private member cannot be deleted, however many parentheses it is
    // in. `delete o.#x.y` deletes a public member and is no such thing.
    if (ts.isDeleteExpression(node)) {
      const operand = unparenthesized(node.expression);
      if (
        ts.isPropertyAccessExpression(operand) &&
        ts.isPrivateIdentifier(operand.name)
      ) {
        refuse(
          operand,
          "The operand of a 'delete' operator cannot be a private identifier.",
        );
      }
    }
    if (ts.isClassElement(node) && ts.isClassLike(node.parent)) {
      classMember(node);
    }
    // No member may be named `#constructor`, whatever kind it is. This
    // comes ahead of the duplicates so that the first of two is the one
    // reported.
    if (
      ts.isPrivateIdentifier(node) &&
      node.text === "#constructor" &&
      ts.isClassElement(node.parent) &&
      node.parent.name === node
    ) {
      refuse(node, "'#constructor' is a reserved word.");
    }
    const duplicate = duplicates.get(node);
    if (duplicate !== undefined) refuse(node, duplicate);
    // A member's own name is a declaration; these two parents are the
    // uses. The parser refuses the third, `o?.#x`, itself.
    if (
      ts.isPrivateIdentifier(node) &&
      (ts.isPropertyAccessExpression(node.parent) ||
        ts.isBinaryExpression(node.parent)) &&
      !names.has(node.text)
    ) {
      refuse(
        node,
        `Private name '${node.text}' is not declared in an enclosing class.`,
      );
    }

    // An arrow function has none of the three of its own, so it is not
    // here: it falls through with what its surroundings allow.
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
      ts.forEachChild(node, (child) =>
        check(child, FUNCTION, jumps, names, strict),
      );
      return;
    }
    if (ts.isClassStaticBlockDeclaration(node)) {
      ts.forEachChild(node, (child) =>
        check(child, METHOD, jumps, names, strict),
      );
      return;
    }
    if (
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isPropertyDeclaration(node)
    ) {
      const inner =
        isConstructor(node) && isDerived(node.parent)
          ? DERIVED_CONSTRUCTOR
          : METHOD;
      // A computed key is evaluated where the class or the object literal
      // is, so it takes the surroundings' allowance and not the member's.
      ts.forEachChild(node, (child) =>
        check(
          child,
          child === node.name ? allowed : inner,
          jumps,
          names,
          strict,
        ),
      );
      return;
    }
    // A class is part of whatever encloses it, its `extends` expression
    // included, which is evaluated outside the body and so sees none of
    // the private names the body declares. A computed key is inside the
    // body and sees them all.
    if (ts.isClassLike(node)) {
      const inner = privateNamesIn(node, names);
      for (const [name, message] of duplicatePrivateNames(node)) {
        duplicates.set(name, message);
      }
      for (const extra of extraConstructors(node)) {
        duplicates.set(
          extra,
          "Multiple constructor implementations are not allowed.",
        );
      }
      ts.forEachChild(node, (child) =>
        check(
          child,
          allowed,
          jumps,
          ts.isHeritageClause(child) ? names : inner,
          strict,
        ),
      );
      return;
    }
    // Everything else is part of whatever encloses it.
    ts.forEachChild(node, (child) =>
      check(child, allowed, jumps, names, strict),
    );
  };

  check(sf, SCRIPT, NO_JUMPS, NO_PRIVATE_NAMES, false);
}
