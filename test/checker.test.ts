import test from "node:test";
import assert from "node:assert/strict";
import { parseSource } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

function compileCheck(src: string) {
  const parsed = parseSource("test.graft", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  if (parsed.diagnostics.length > 0 || !parsed.cst) {
    return { ir: null, diagnostics: parsed.diagnostics };
  }
  return checkModule(parsed.cst);
}

test("accepts arithmetic fixture, forward calls, recursion, and both let forms", () => {
  const src =
    "module arithmetic\n" +
    "export double fact\n\n" +
    "defn double [value: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000001"\n' +
    "  requires (> value 0)\n" +
    "  ensures (= result (* value 2))\n" +
    "  body\n" +
    "    helper value\n\n" +
    "defn helper [n: Int] -> Int ! pure\n" +
    "  body\n" +
    "    let doubled: Int = * n 2\n" +
    "      doubled\n\n" +
    "defn fact [n: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000002"\n' +
    "  requires (>= n 0)\n" +
    "  body\n" +
    "    let base =\n" +
    "      if = n 0\n" +
    "        1\n" +
    "        * n (fact (- n 1))\n" +
    "      base\n";
  const res = compileCheck(src);
  assert.equal(res.diagnostics.filter((d) => d.severity === "error").length, 0, JSON.stringify(res.diagnostics));
  assert.ok(res.ir);
  assert.equal(res.ir.functions.length, 3);
  assert.deepEqual(res.ir.exports, ["double", "fact"]);
});

test("rejects wrong types, non-Bool if condition, wrong arity, and (1) invalid call", () => {
  const wrongRet =
    "module m\n" +
    "defn f [] -> Int ! pure\n" +
    "  body\n" +
    '    "hello"\n';
  assert.equal(compileCheck(wrongRet).diagnostics[0]?.code, "E_TYPE");

  const nonBoolCond =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    if x\n" +
    "      1\n" +
    "      2\n";
  assert.equal(compileCheck(nonBoolCond).diagnostics[0]?.code, "E_TYPE");

  const branchMismatch =
    "module m\n" +
    "defn f [b: Bool] -> Int ! pure\n" +
    "  body\n" +
    "    if b\n" +
    "      1\n" +
    '      "two"\n';
  assert.equal(compileCheck(branchMismatch).diagnostics[0]?.code, "E_TYPE");

  const badArity =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    + x 1 2\n";
  assert.equal(compileCheck(badArity).diagnostics[0]?.code, "E_ARITY");

  const invalidCall =
    "module m\n" +
    "defn f [] -> Int ! pure\n" +
    "  body\n" +
    "    (1)\n";
  assert.equal(compileCheck(invalidCall).diagnostics[0]?.code, "E_TYPE");
});

test("rejects duplicate names and duplicate IDs with related spans", () => {
  const dupId =
    "module m\n" +
    "export a b\n" +
    "defn a [] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000001"\n' +
    "  body\n" +
    "    1\n" +
    "defn b [] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000001"\n' +
    "  body\n" +
    "    2\n";
  const r1 = compileCheck(dupId);
  const d1 = r1.diagnostics.find((d) => d.code === "E_DUPLICATE_ID");
  assert.ok(d1);
  assert.equal(d1.related?.length, 1);
  assert.equal(d1.related?.[0]?.span.startLine, 4);

  const dupName =
    "module m\n" +
    "defn a [] -> Int ! pure\n" +
    "  body\n" +
    "    1\n" +
    "defn a [] -> Int ! pure\n" +
    "  body\n" +
    "    2\n";
  const r2 = compileCheck(dupName);
  const d2 = r2.diagnostics.find((d) => d.code === "E_NAME");
  assert.ok(d2);
  assert.equal(d2.related?.length, 1);
  assert.equal(d2.related?.[0]?.span.startLine, 2);
});

test("rejects shadowing, unused locals, unbound names in uncalled code, and warns on unused params", () => {
  const shadow =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    let x = 2\n" +
    "      x\n";
  assert.equal(compileCheck(shadow).diagnostics[0]?.code, "E_SCOPE");

  const unusedLocal =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    let y = 2\n" +
    "      x\n";
  assert.equal(compileCheck(unusedLocal).diagnostics[0]?.code, "E_UNUSED_BINDING");

  const selfInit =
    "module m\n" +
    "defn f [] -> Int ! pure\n" +
    "  body\n" +
    "    let x = x\n" +
    "      x\n";
  assert.equal(compileCheck(selfInit).diagnostics[0]?.code, "E_NAME");

  const unusedPrivateBad =
    "module m\n" +
    "export ok\n" +
    "defn ok [] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000001"\n' +
    "  body\n" +
    "    1\n" +
    "defn dead [] -> Int ! pure\n" +
    "  body\n" +
    "    missing-name\n";
  assert.equal(compileCheck(unusedPrivateBad).diagnostics[0]?.code, "E_NAME");

  const unusedParam =
    "module m\n" +
    "defn f [unused: Int] -> Int ! pure\n" +
    "  body\n" +
    "    1\n";
  const r = compileCheck(unusedParam);
  assert.equal(r.diagnostics.filter((d) => d.severity === "error").length, 0);
  assert.equal(r.diagnostics.filter((d) => d.severity === "warning").length, 1);
});

test("enforces contract whitelist: result scope and no user function calls", () => {
  const resultInRequires =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  requires (> result 0)\n" +
    "  body\n" +
    "    x\n";
  assert.equal(compileCheck(resultInRequires).diagnostics[0]?.code, "E_SCOPE");

  const bindResult =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    let result = x\n" +
    "      result\n";
  assert.equal(compileCheck(bindResult).diagnostics[0]?.code, "E_SCOPE");

  const helperInContract =
    "module m\n" +
    "defn is-pos [n: Int] -> Bool ! pure\n" +
    "  body\n" +
    "    > n 0\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  requires (is-pos x)\n" +
    "  body\n" +
    "    x\n";
  assert.equal(compileCheck(helperInContract).diagnostics[0]?.code, "E_CONTRACT_FORM");

  const helperInEnsures =
    "module m\n" +
    "defn is-pos [n: Int] -> Bool ! pure\n" +
    "  body\n" +
    "    > n 0\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  ensures (is-pos result)\n" +
    "  body\n" +
    "    x\n";
  assert.equal(compileCheck(helperInEnsures).diagnostics[0]?.code, "E_CONTRACT_FORM");
});

test("rejects exported defn without UUID, non-canonical UUID, and Stage 2 types/primitives", () => {
  const missingId =
    "module m\n" +
    "export f\n" +
    "defn f [] -> Int ! pure\n" +
    "  body\n" +
    "    1\n";
  assert.equal(compileCheck(missingId).diagnostics[0]?.code, "E_SYNTAX");

  const upperUuid =
    "module m\n" +
    "export f\n" +
    "defn f [] -> Int ! pure\n" +
    '  id "018F0000-0000-7000-8000-000000000001"\n' +
    "  body\n" +
    "    1\n";
  assert.equal(compileCheck(upperUuid).diagnostics[0]?.code, "E_SYNTAX");

  const unitType =
    "module m\n" +
    "defn f [u: Unit] -> Int ! pure\n" +
    "  body\n" +
    "    1\n";
  assert.equal(compileCheck(unitType).diagnostics[0]?.code, "E_UNSUPPORTED");

  const divCall =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    div x 2\n";
  assert.equal(compileCheck(divCall).diagnostics[0]?.code, "E_UNSUPPORTED");
});
