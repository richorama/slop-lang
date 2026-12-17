import test from "node:test";
import assert from "node:assert/strict";
import { parseSource } from "../src/parser.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

function parseOk(src: string) {
  const res = parseSource("test.slop", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  assert.equal(res.diagnostics.length, 0, JSON.stringify(res.diagnostics, null, 2));
  assert.ok(res.cst);
  // Lossless reconstruction check
  const rebuilt = res.cst.tokens.map((t) => t.leadingTrivia + t.raw).join("") + res.cst.trailingTrivia;
  assert.equal(rebuilt, src);
  return res.cst;
}

function parseErrCodes(src: string): string[] {
  const res = parseSource("test.slop", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  return res.diagnostics.map((d) => d.code);
}

test("parses learn.md banking module (record with id UUID + id: String, enum, cond, match, field, with, block record init, examples)", () => {
  const src =
    "module banking\n" +
    "export Account Transfer TransferError transfer\n\n" +
    "record Account\n" +
    '  id "018f0000-0000-7000-8000-000000000011"\n' +
    "  id: String\n" +
    "  pence: Int\n\n" +
    "record Transfer\n" +
    '  id "018f0000-0000-7000-8000-000000000012"\n' +
    "  source: Account\n" +
    "  destination: Account\n\n" +
    "enum TransferError\n" +
    '  id "018f0000-0000-7000-8000-000000000013"\n' +
    "  InvalidAmount\n" +
    "  InvalidBalance\n" +
    "  SameAccount\n" +
    "  InsufficientFunds\n\n" +
    "defn transfer [source: Account, destination: Account, amount: Int] -> Result<Transfer, TransferError> ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000014"\n' +
    "  ensures\n" +
    "    match result\n" +
    "      case Ok next\n" +
    "        let from = field next :source\n" +
    "          let to = field next :destination\n" +
    "            and\n" +
    "              = (field from :id) (field source :id)\n" +
    "              = (+ (field from :pence) (field to :pence))\n" +
    "                (+ (field source :pence) (field destination :pence))\n" +
    "      case Err _\n" +
    "        true\n" +
    "  body\n" +
    "    let available = field source :pence\n" +
    "      let target = field destination :pence\n" +
    "        cond\n" +
    "          case <= amount 0\n" +
    "            Err TransferError.InvalidAmount\n" +
    "          case or (< available 0) (< target 0)\n" +
    "            Err TransferError.InvalidBalance\n" +
    "          case = (field source :id) (field destination :id)\n" +
    "            Err TransferError.SameAccount\n" +
    "          case < available amount\n" +
    "            Err TransferError.InsufficientFunds\n" +
    "          else\n" +
    "            Ok\n" +
    "              Transfer\n" +
    "                :source (with source :pence (- available amount))\n" +
    "                :destination (with destination :pence (+ target amount))\n\n" +
    'example "successful transfer"\n' +
    '  let source = Account :id "A" :pence 1000\n' +
    '    let destination = Account :id "B" :pence 250\n' +
    "      match (transfer source destination 300)\n" +
    "        case Ok next\n" +
    "          = (field (field next :source) :pence) 700\n" +
    "        case Err _\n" +
    "          false\n\n" +
    'example "insufficient funds"\n' +
    "  = (transfer\n" +
    '      (Account :id "A" :pence 100)\n' +
    '      (Account :id "B" :pence 250)\n' +
    "      101)\n" +
    "    (Err TransferError.InsufficientFunds)\n";

  const cst = parseOk(src);
  assert.equal(cst.declarations.length, 6);
  assert.equal(cst.declarations[0]!.kind, "RecordDecl");
  if (cst.declarations[0]!.kind === "RecordDecl") {
    assert.equal(cst.declarations[0]!.idClause?.value, "018f0000-0000-7000-8000-000000000011");
    assert.deepEqual(
      cst.declarations[0]!.fields.map((f) => f.name),
      ["id", "pence"],
    );
  }
  assert.equal(cst.declarations[2]!.kind, "EnumDecl");
  assert.equal(cst.declarations[3]!.kind, "DefnDecl");
  assert.equal(cst.declarations[4]!.kind, "ExampleDecl");
  assert.equal(cst.declarations[5]!.kind, "ExampleDecl");
});

test("parses use imports, Fn types, vectors, unit, fn lambdas, block field clauses, and nested match patterns", () => {
  const src =
    "module demo\n" +
    "use banking [Account transfer]\n" +
    "export doubled\n\n" +
    "enum LookupError\n" +
    "  Missing\n" +
    "  InvalidKey String\n\n" +
    "defn doubled [items: Vec<Int>, f: Fn<[Int, String], Option<Vec<Int>>>] -> Vec<Int> ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000020"\n' +
    "  body\n" +
    "    let empty: Vec<Int> = []\n" +
    "      let u: Unit = unit\n" +
    "        map [1, 2, (+ 1 2)]\n" +
    "          fn [x: Int] -> Int ! pure\n" +
    "            * x 2\n\n" +
    "defn inspect-nested [r: Result<Option<Int>, LookupError>] -> Int ! pure\n" +
    "  body\n" +
    "    match r\n" +
    "      case Ok (Some v)\n" +
    "        v\n" +
    "      case Ok None\n" +
    "        0\n" +
    "      case Err (LookupError.InvalidKey msg)\n" +
    "        string-length msg\n" +
    "      case Err LookupError.Missing\n" +
    "        -1\n\n" +
    "defn block-with [a: Account] -> Account ! pure\n" +
    "  body\n" +
    "    with a\n" +
    "      :pence\n" +
    "        + 10 20\n";

  const cst = parseOk(src);
  assert.equal(cst.uses.length, 1);
  assert.deepEqual(cst.uses[0]!.names, ["Account", "transfer"]);
  assert.equal(cst.declarations.length, 4);
});

test("rejects malformed Stage 2 syntax and keeps Stage 3 forms E_UNSUPPORTED", () => {
  // cond without else
  assert.ok(
    parseErrCodes(
      "module m\ndefn f [] -> Int ! pure\n  body\n    cond\n      case true\n        1\n",
    ).includes("E_SYNTAX"),
  );
  // mixed inline and block record fields
  assert.ok(
    parseErrCodes(
      "module m\nrecord R\n  a: Int\n  b: Int\ndefn f [] -> R ! pure\n  body\n    R :a 1\n      :b 2\n",
    ).includes("E_SYNTAX"),
  );
  // empty record
  assert.ok(parseErrCodes("module m\nrecord Empty\n").includes("E_SYNTAX"));
  // empty enum
  assert.ok(parseErrCodes("module m\nenum Empty\n").includes("E_SYNTAX"));
  // trailing comma in vector
  assert.ok(
    parseErrCodes("module m\ndefn f [] -> Vec<Int> ! pure\n  body\n    [1, 2,]\n").includes("E_SYNTAX"),
  );
  // Stage 3 defadapter still E_UNSUPPORTED
  assert.ok(
    parseErrCodes("module m\ndefadapter Slugs\n  operation make [s: String] -> String\n").includes("E_UNSUPPORTED"),
  );
});
