import test from "node:test";
import assert from "node:assert/strict";
import { parseSource } from "../src/parser.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

test("parses arithmetic fixture into lossless CST", () => {
  const src =
    "module arithmetic\n" +
    "export double\n\n" +
    "; a comment\n" +
    "defn double [value: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000001"\n' +
    "  requires (> value 0)\n" +
    "  ensures (= result (* value 2))\n" +
    "  body\n" +
    "    * value 2\n";
  const res = parseSource("arithmetic.graft", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  assert.equal(res.diagnostics.length, 0);
  assert.ok(res.cst);
  assert.equal(res.cst.moduleDecl.name, "arithmetic");
  assert.equal(res.cst.exports.length, 1);
  assert.equal(res.cst.declarations.length, 1);
  const fn = res.cst.declarations[0]!;
  assert.equal(fn.kind, "DefnDecl");
  assert.equal(fn.name, "double");
  assert.equal(fn.params.length, 1);
  assert.equal(fn.requires.length, 1);
  assert.equal(fn.ensures.length, 1);
  assert.equal(fn.body.expr.kind, "CallExpr");
});

test("parses inline let, block-valued let, zero-arg call (f), bare f, and multiline parens", () => {
  const src =
    "module demo\n\n" +
    "defn helper [] -> Int ! pure\n" +
    "  body\n" +
    "    42\n\n" +
    "defn calc [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    let a: Int = (helper)\n" +
    "      let b =\n" +
    "        if < x 0\n" +
    "          - x\n" +
    "          x\n" +
    "        (+\n" +
    "          a\n" +
    "          b)\n";
  const res = parseSource("demo.graft", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  assert.equal(res.diagnostics.length, 0, JSON.stringify(res.diagnostics));
  const calc = res.cst?.declarations[1];
  assert.equal(calc?.kind, "DefnDecl");
  assert.equal(calc.body.expr.kind, "LetExpr");
  assert.equal(calc.body.expr.typeAnnotation?.name, "Int");
  assert.equal(calc.body.expr.init.kind, "CallExpr");
  assert.equal(calc.body.expr.body.kind, "LetExpr");
});

test("rejects malformed indentation, bad dedent, wrapped defn header, and ! []", () => {
  const badIndent =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "   body\n" +
    "     x\n";
  assert.equal(parseSource("m.graft", Buffer.from(badIndent, "utf8"), DEFAULT_PROFILE).diagnostics[0]?.code, "E_LAYOUT");

  const wrappedHeader =
    "module m\n" +
    "defn f [x: Int,\n" +
    "  y: Int] -> Int ! pure\n" +
    "  body\n" +
    "    x\n";
  assert.equal(parseSource("m.graft", Buffer.from(wrappedHeader, "utf8"), DEFAULT_PROFILE).diagnostics[0]?.code, "E_SYNTAX");

  const emptyEffects =
    "module m\n" +
    "defn f [] -> Int ! []\n" +
    "  body\n" +
    "    1\n";
  assert.equal(parseSource("m.graft", Buffer.from(emptyEffects, "utf8"), DEFAULT_PROFILE).diagnostics[0]?.code, "E_SYNTAX");

  const misordered =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  ensures (= result x)\n" +
    "  requires (> x 0)\n" +
    "  body\n" +
    "    x\n";
  assert.equal(parseSource("m.graft", Buffer.from(misordered, "utf8"), DEFAULT_PROFILE).diagnostics[0]?.code, "E_SYNTAX");

  const trailingComma =
    "module m\n" +
    "defn f [x: Int,] -> Int ! pure\n" +
    "  body\n" +
    "    x\n";
  assert.equal(parseSource("m.graft", Buffer.from(trailingComma, "utf8"), DEFAULT_PROFILE).diagnostics[0]?.code, "E_SYNTAX");
});

test("explicitly rejects Stage 2+ forms with E_UNSUPPORTED", () => {
  const cases = [
    "module m\nuse other [a]\n",
    "module m\nrecord R\n  x: Int\n",
    "module m\nenum E\n  A\n",
    "module m\ndefadapter slugs\n  operation make [t: String] -> String\n",
    'module m\nexample "ok"\n  true\n',
    "module m\ndefn f [] -> Int ! [slugs.make]\n  body\n    1\n",
    "module m\ndefn f [x: Int] -> Int ! pure\n  body\n    cond\n      case > x 0\n        1\n      else\n        0\n",
    "module m\ndefn f [x: Int] -> Int ! pure\n  body\n    match x\n      case _\n        0\n",
    "module m\ndefn f [] -> Int ! pure\n  body\n    [1, 2]\n",
    "module m\ndefn f [] -> Int ! pure\n  body\n    unit\n",
  ];
  for (const src of cases) {
    const res = parseSource("u.graft", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
    assert.ok(res.diagnostics.length > 0, `Expected error for:\n${src}`);
    assert.equal(res.diagnostics[0]?.code, "E_UNSUPPORTED", `Expected E_UNSUPPORTED for:\n${src}\nGot: ${JSON.stringify(res.diagnostics)}`);
  }
});
