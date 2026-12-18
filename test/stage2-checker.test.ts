import test from "node:test";
import assert from "node:assert/strict";
import { parseSource } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { serializeExprView, serializeModuleView } from "../src/sexp-view.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

function compileCheck(src: string) {
  const parsed = parseSource("test.slop", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  if (parsed.diagnostics.length > 0 || !parsed.cst) {
    return { ir: null, diagnostics: parsed.diagnostics };
  }
  return checkModule(parsed.cst);
}

function errorCodes(src: string): string[] {
  return compileCheck(src)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.code);
}

test("type-checks full learn.md banking module (records, enums, cond, match, field, with, contracts, examples)", () => {
  const src =
    "module banking\n" +
    "export Account Transfer TransferError transfer\n\n" +
    "record Account\n" +
    '  id "018f0000-0000-7000-8000-000000000101"\n' +
    "  id: String\n" +
    "  pence: Int\n\n" +
    "record Transfer\n" +
    '  id "018f0000-0000-7000-8000-000000000102"\n' +
    "  from: Account\n" +
    "  to: Account\n\n" +
    "enum TransferError\n" +
    '  id "018f0000-0000-7000-8000-000000000103"\n' +
    "  InvalidAmount\n" +
    "  SameAccount\n" +
    "  InsufficientFunds Int\n\n" +
    "defn transfer [from: Account, to: Account, pence: Int] -> Result<Transfer, TransferError> ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000104"\n' +
    "  requires (>= (field from :pence) 0)\n" +
    "  requires (>= (field to :pence) 0)\n" +
    "  ensures\n" +
    "    match result\n" +
    "      case Ok moved\n" +
    "        = (+ (field (field moved :from) :pence) (field (field moved :to) :pence))\n" +
    "          (+ (field from :pence) (field to :pence))\n" +
    "      case Err _\n" +
    "        true\n" +
    "  body\n" +
    "    cond\n" +
    "      case <= pence 0\n" +
    "        Err TransferError.InvalidAmount\n" +
    "      case = (field from :id) (field to :id)\n" +
    "        Err TransferError.SameAccount\n" +
    "      case < (field from :pence) pence\n" +
    "        Err (TransferError.InsufficientFunds (field from :pence))\n" +
    "      else\n" +
    "        Ok\n" +
    "          Transfer\n" +
    "            :from (with from :pence (- (field from :pence) pence))\n" +
    "            :to (with to :pence (+ (field to :pence) pence))\n\n" +
    'example "moves pence between accounts"\n' +
    "  let a = Account :id \"A\" :pence 1000\n" +
    "    let b = Account :id \"B\" :pence 250\n" +
    "      match transfer a b 300\n" +
    "        case Ok moved\n" +
    "          and\n" +
    "            = (field (field moved :from) :pence) 700\n" +
    "            = (field (field moved :to) :pence) 550\n" +
    "        case Err _\n" +
    "          false\n";
  const res = compileCheck(src);
  assert.deepEqual(
    res.diagnostics.filter((d) => d.severity === "error"),
    [],
    JSON.stringify(res.diagnostics, null, 2),
  );
  assert.ok(res.ir);
  assert.equal(res.ir.records.length, 2);
  assert.equal(res.ir.enums.length, 1);
  assert.equal(res.ir.functions.length, 1);
  assert.equal(res.ir.examples.length, 1);
});

test("enforces nominal record/enum typing, rejects recursive types (direct and via Vec/Fn), and validates fields", () => {
  const nominalMismatch =
    "module m\n" +
    "record A\n" +
    "  x: Int\n" +
    "record B\n" +
    "  x: Int\n" +
    "defn f [a: A] -> B ! pure\n" +
    "  body\n" +
    "    a\n";
  assert.ok(errorCodes(nominalMismatch).includes("E_TYPE"));

  const missingField =
    "module m\n" +
    "record Pair\n" +
    "  a: Int\n" +
    "  b: Int\n" +
    "defn f [] -> Pair ! pure\n" +
    "  body\n" +
    "    Pair :a 1\n";
  assert.ok(errorCodes(missingField).includes("E_TYPE"));

  const dupFieldInit =
    "module m\n" +
    "record Pair\n" +
    "  a: Int\n" +
    "defn f [] -> Pair ! pure\n" +
    "  body\n" +
    "    Pair :a 1 :a 2\n";
  assert.ok(errorCodes(dupFieldInit).includes("E_TYPE"));

  const unknownFieldWith =
    "module m\n" +
    "record Pair\n" +
    "  a: Int\n" +
    "defn f [p: Pair] -> Pair ! pure\n" +
    "  body\n" +
    "    with p :nope 2\n";
  assert.ok(errorCodes(unknownFieldWith).includes("E_TYPE"));

  const recDirect =
    "module m\n" +
    "record Node\n" +
    "  next: Option<Node>\n";
  assert.ok(errorCodes(recDirect).includes("E_TYPE"));

  const recViaVec =
    "module m\n" +
    "record Tree\n" +
    "  kids: Vec<Tree>\n";
  assert.ok(errorCodes(recViaVec).includes("E_TYPE"));

  const recMutualViaFn =
    "module m\n" +
    "record A\n" +
    "  f: Fn<[B], Int>\n" +
    "enum B\n" +
    "  Wrap A\n";
  assert.ok(errorCodes(recMutualViaFn).includes("E_TYPE"));
});

test("enforces bidirectional inference: unannotated [] fails, annotated [] and contextual None/Ok/Err succeed", () => {
  const unannotatedEmpty =
    "module m\n" +
    "defn take-ints [xs: Vec<Int>] -> Int ! pure\n" +
    "  body\n" +
    "    length xs\n" +
    "defn f [] -> Int ! pure\n" +
    "  body\n" +
    "    let items = []\n" +
    "      take-ints items\n";
  assert.ok(errorCodes(unannotatedEmpty).includes("E_TYPE"));

  const annotatedEmpty =
    "module m\n" +
    "defn f [] -> Vec<Int> ! pure\n" +
    "  body\n" +
    "    let items: Vec<Int> = []\n" +
    "      vec-push items 1\n";
  assert.deepEqual(errorCodes(annotatedEmpty), []);

  const nestedConstructors =
    "module m\n" +
    "defn f [b: Bool] -> Result<Option<Int>, String> ! pure\n" +
    "  body\n" +
    "    if b\n" +
    "      Ok None\n" +
    "      Err \"nope\"\n";
  assert.deepEqual(errorCodes(nestedConstructors), []);

  const unannotatedNone =
    "module m\n" +
    "defn f [] -> Int ! pure\n" +
    "  body\n" +
    "    let x = None\n" +
    "      match x\n" +
    "        case None\n" +
    "          0\n" +
    "        case Some _\n" +
    "          1\n";
  assert.ok(errorCodes(unannotatedNone).includes("E_TYPE"));
});

test("enforces recursive match exhaustiveness and arm reachability with E_MATCH", () => {
  const missingErr =
    "module m\n" +
    "defn f [r: Result<Int, String>] -> Int ! pure\n" +
    "  body\n" +
    "    match r\n" +
    "      case Ok v\n" +
    "        v\n";
  assert.ok(errorCodes(missingErr).includes("E_MATCH"));

  const nestedMissing =
    "module m\n" +
    "defn f [r: Result<Option<Bool>, String>] -> Int ! pure\n" +
    "  body\n" +
    "    match r\n" +
    "      case Ok (Some true)\n" +
    "        1\n" +
    "      case Ok None\n" +
    "        2\n" +
    "      case Err _\n" +
    "        3\n";
  assert.ok(errorCodes(nestedMissing).includes("E_MATCH"));

  const nestedExhaustive =
    "module m\n" +
    "defn f [r: Result<Option<Bool>, String>] -> Int ! pure\n" +
    "  body\n" +
    "    match r\n" +
    "      case Ok (Some true)\n" +
    "        1\n" +
    "      case Ok (Some false)\n" +
    "        2\n" +
    "      case Ok None\n" +
    "        3\n" +
    "      case Err _\n" +
    "        4\n";
  assert.deepEqual(errorCodes(nestedExhaustive), []);

  const unreachableArm =
    "module m\n" +
    "defn f [o: Option<Int>] -> Int ! pure\n" +
    "  body\n" +
    "    match o\n" +
    "      case _\n" +
    "        0\n" +
    "      case None\n" +
    "        1\n";
  assert.ok(errorCodes(unreachableArm).includes("E_MATCH"));

  const unreachableAfterAllCtors =
    "module m\n" +
    "defn f [b: Bool] -> Int ! pure\n" +
    "  body\n" +
    "    match b\n" +
    "      case true\n" +
    "        1\n" +
    "      case false\n" +
    "        0\n" +
    "      case _\n" +
    "        2\n";
  assert.ok(errorCodes(unreachableAfterAllCtors).includes("E_MATCH"));

  const bindResultInPattern =
    "module m\n" +
    "defn f [o: Option<Int>] -> Int ! pure\n" +
    "  body\n" +
    "    match o\n" +
    "      case Some result\n" +
    "        result\n" +
    "      case None\n" +
    "        0\n";
  assert.ok(errorCodes(bindResultInPattern).includes("E_SCOPE"));
});

test("supports pure fn closures, first-class pure defn, map, fold, and rejects Fn in = or exported facade", () => {
  const validHof =
    "module m\n" +
    "export total-doubled\n" +
    "defn double [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    * x 2\n" +
    "defn total-doubled [xs: Vec<Int>, bonus: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000201"\n' +
    "  body\n" +
    "    let doubled = map xs double\n" +
    "      let add =\n" +
    "        fn [acc: Int, item: Int] -> Int ! pure\n" +
    "          + acc (+ item bonus)\n" +
    "        fold add 0 doubled\n";
  assert.deepEqual(errorCodes(validHof), []);

  const eqOnFn =
    "module m\n" +
    "defn id-int [x: Int] -> Int ! pure\n" +
    "  body\n" +
    "    x\n" +
    "defn f [] -> Bool ! pure\n" +
    "  body\n" +
    "    = id-int id-int\n";
  assert.ok(errorCodes(eqOnFn).includes("E_TYPE"));

  const eqOnRecordWithFn =
    "module m\n" +
    "record Box\n" +
    "  cb: Fn<[Int], Int>\n" +
    "defn f [a: Box, b: Box] -> Bool ! pure\n" +
    "  body\n" +
    "    = a b\n";
  assert.ok(errorCodes(eqOnRecordWithFn).includes("E_TYPE"));

  const exportedFnParam =
    "module m\n" +
    "export apply\n" +
    "defn apply [f: Fn<[Int], Int>, x: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000202"\n' +
    "  body\n" +
    "    f x\n";
  assert.ok(errorCodes(exportedFnParam).includes("E_TYPE"));

  const exportedPrivateType =
    "module m\n" +
    "export leak\n" +
    "record Secret\n" +
    "  v: Int\n" +
    "defn leak [] -> Secret ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000203"\n' +
    "  body\n" +
    "    Secret :v 1\n";
  assert.ok(errorCodes(exportedPrivateType).includes("E_TYPE"));
});

test("enforces Stage 2 contract whitelist (allows div/at/vec-push/match/cond, forbids map/fold/fn/local Fn call)", () => {
  const validContract =
    "module m\n" +
    "defn head-or-zero [xs: Vec<Int>] -> Int ! pure\n" +
    "  requires (> (length xs) 0)\n" +
    "  ensures\n" +
    "    match at xs 0\n" +
    "      case Some v\n" +
    "        = result v\n" +
    "      case None\n" +
    "        false\n" +
    "  body\n" +
    "    match at xs 0\n" +
    "      case Some v\n" +
    "        v\n" +
    "      case None\n" +
    "        0\n";
  assert.deepEqual(errorCodes(validContract), []);

  const mapInContract =
    "module m\n" +
    "defn f [xs: Vec<Int>] -> Int ! pure\n" +
    "  requires\n" +
    "    = (length (map xs (fn [n: Int] -> Int ! pure\n" +
    "      n))) 0\n" +
    "  body\n" +
    "    length xs\n";
  const codes = errorCodes(mapInContract);
  assert.ok(codes.includes("E_CONTRACT_FORM") || codes.includes("E_SYNTAX"));

  const localFnInContract =
    "module m\n" +
    "defn f [cb: Fn<[Int], Bool>, x: Int] -> Int ! pure\n" +
    "  requires (cb x)\n" +
    "  body\n" +
    "    x\n";
  assert.ok(errorCodes(localFnInContract).includes("E_CONTRACT_FORM"));

  const fnExprInContract =
    "module m\n" +
    "defn f [x: Int] -> Int ! pure\n" +
    "  requires\n" +
    "    let g =\n" +
    "      fn [n: Int] -> Bool ! pure\n" +
    "        > n 0\n" +
    "      g x\n" +
    "  body\n" +
    "    x\n";
  assert.ok(errorCodes(fnExprInContract).includes("E_CONTRACT_FORM"));
});

test("checks examples (must be Bool, unique labels, may call user defns)", () => {
  const nonBoolExample =
    "module m\n" +
    'example "not a bool"\n' +
    "  42\n";
  assert.ok(errorCodes(nonBoolExample).includes("E_TYPE"));

  const dupExample =
    "module m\n" +
    'example "same"\n' +
    "  true\n" +
    'example "same"\n' +
    "  true\n";
  assert.ok(errorCodes(dupExample).includes("E_NAME"));
});

test("emits canonical schema-v1 sexp-view for Stage 2 forms (construct, record, field, with, cond, match, fn, vector, unit)", () => {
  const src =
    "module views\n" +
    "record Money\n" +
    "  pence: Int\n" +
    "  currency: String\n" +
    "defn demo [m: Money] -> Int ! pure\n" +
    "  body\n" +
    "    let u = unit\n" +
    "      let xs = [1, 2]\n" +
    "        let m2 = Money :currency \"GBP\" :pence 250\n" +
    "          let m3 = with m2 :pence (field m :pence)\n" +
    "            let inc =\n" +
    "              fn [value: Int] -> Int ! pure\n" +
    "                * value 2\n" +
    "              match Some (field m3 :pence)\n" +
    "                case Some v\n" +
    "                  cond\n" +
    "                    case > v 0\n" +
    "                      inc (+ v (length xs))\n" +
    "                    else\n" +
    "                      match u\n" +
    "                        case _\n" +
    "                          0\n" +
    "                case None\n" +
    "                  0\n";
  const res = compileCheck(src);
  assert.deepEqual(res.diagnostics, []);
  assert.ok(res.ir);
  const bodyView = serializeExprView(res.ir.functions[0]!.body);
  assert.ok(bodyView.includes("(unit)"), bodyView);
  assert.ok(bodyView.includes("(vector (int 1) (int 2))"), bodyView);
  // Field order preserved in source order (:currency then :pence)
  assert.ok(bodyView.includes('(record Money (:currency (string "GBP")) (:pence (int 250)))'), bodyView);
  assert.ok(bodyView.includes("(with (ref m2) (:pence (field (ref m) :pence)))"), bodyView);
  assert.ok(bodyView.includes("(fn ((param value Int)) Int (effects) (call (primitive *) (ref value) (int 2)))"), bodyView);
  assert.ok(bodyView.includes("(match (construct Some (field (ref m3) :pence)) (arm (p-construct Some (p-bind v)) (cond (case (call (primitive >) (ref v) (int 0))"), bodyView);
  const modView = serializeModuleView(res.ir);
  assert.ok(modView.includes("(record-decl Money"), modView);
});

test("selection requires pure callbacks with the right result and is not a contract form", () => {
  const header = `module select

defn identity [x: Int] -> Int ! pure
  body
    x
`;
  for (const op of ["filter", "filter-map"]) {
    assert.ok(errorCodes(`${header}
example "wrong callback"
  = (length (${op} [1] identity)) 1
`).includes("E_TYPE"));
    assert.ok(errorCodes(`${header}
defn f [xs: Vec<Int>] -> Int ! pure
  requires = (length (${op} xs identity)) 0
  body
    length xs
`).includes("E_CONTRACT_FORM"));
  }
  assert.ok(errorCodes(`${header}
example "wrong elements"
  = (string-join [1] ",") "1"
`).includes("E_TYPE"));
});

test("vec-scan requires an accumulator-preserving callback and is forbidden in contracts", () => {
  const header = `module totals

defn add [a: Int, x: Int] -> Int ! pure
  body
    + a x
`;
  assert.ok(errorCodes(`${header}
example "inconsistent seed type"
  = (length (vec-scan add false [1])) 1
`).includes("E_TYPE"));
  assert.ok(errorCodes(`${header}
defn f [xs: Vec<Int>] -> Int ! pure
  requires = (length (vec-scan add 0 xs)) 0
  body
    length xs
`).includes("E_CONTRACT_FORM"));
});

test("flatten removes exactly one level and slice takes two integer bounds", () => {
  for (const [expr, code] of [
    ["vec-flatten [1]", "E_TYPE"], ["vec-flatten [[1], [false]]", "E_TYPE"],
    ["vec-flatten [[1]] [[2]]", "E_ARITY"], ["vec-slice [1] 0", "E_ARITY"],
    ["vec-slice [1] true 1", "E_TYPE"], ["vec-slice false 0 1", "E_TYPE"],
  ] as const) {
    assert.ok(errorCodes(`module batches\nexample "bad"\n  = (length (${expr})) 1\n`).includes(code), expr);
  }
  assert.deepEqual(errorCodes(`module batches
defn empty [] -> Vec<Int> ! pure
  body
    vec-flatten []
example "nested"
  = (vec-flatten [[[1]], [], [[2]]]) [[1], [2]]
`), []);
});
