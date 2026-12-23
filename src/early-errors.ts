// Early errors tsc's parser does not report. JavaScript refuses a script
// that spells `new.target`, `super()`, or `super.x` where the enclosing
// function cannot have one, before any of it runs; tsc leaves all three to
// its checker, which the bridge does not run. This pass walks the tsc tree
// once, tracking which of the three the current position may spell, and
// throws a `ParseError` at the first one that is not allowed.
//
// It runs over the whole tree, including what the lowering replaces with
// `Unsupported`: a script that is a `SyntaxError` is one wherever the
// offending construct sits.

import * as ts from "./ts.js";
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

function isDerived(node: ts.ClassLikeDeclaration): boolean {
  return (node.heritageClauses ?? []).some(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
  );
}

/** Throw a `ParseError` for the first `new.target`, `super()`, or
 * `super.x` in `sf` that stands where JavaScript does not allow it.
 * `fileName` names the source in the error. */
export function checkEarlyErrors(sf: ts.SourceFile, fileName: string): void {
  const refuse = (node: ts.Node, message: string): never => {
    throw parseErrorAt(sf, fileName, node.getStart(sf), message);
  };

  const check = (node: ts.Node, allowed: Allowed): void => {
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

    // An arrow function has none of the three of its own, so it is not
    // here: it falls through with what its surroundings allow.
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
      ts.forEachChild(node, (child) => check(child, FUNCTION));
      return;
    }
    if (ts.isClassStaticBlockDeclaration(node)) {
      ts.forEachChild(node, (child) => check(child, METHOD));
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
        ts.isConstructorDeclaration(node) &&
        isDerived(node.parent as ts.ClassLikeDeclaration)
          ? DERIVED_CONSTRUCTOR
          : METHOD;
      const name = ts.getNameOfDeclaration(node);
      // A computed key is evaluated where the class or the object literal
      // is, so it takes the surroundings' allowance and not the member's.
      ts.forEachChild(node, (child) =>
        check(child, child === name ? allowed : inner),
      );
      return;
    }
    // Everything else, a class and its `extends` expression included, is
    // part of whatever encloses it.
    ts.forEachChild(node, (child) => check(child, allowed));
  };

  check(sf, SCRIPT);
}
