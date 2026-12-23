"use strict";

function f() {
  return new.target;
}

class A {
  constructor() {
    this.seen = new.target;
    this.viaArrow = (() => new.target)();
  }
}

class B extends A {}

var plain = f() === undefined;
var constructed = new f() instanceof f;
var derived = new B().seen === B && new B().viaArrow === B;
