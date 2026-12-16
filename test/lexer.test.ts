import test from "node:test";
import assert from "node:assert/strict";
import { lex } from "../src/lexer.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

test("lexes arithmetic fixture losslessly and reconstructs exact source", () => {
  const src =
    "module arithmetic\n" +
    "; line comment\n" +
    "export double\n\n" +
    "defn double [value: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000001"\n' +
    "  requires (> value 0)\n" +
    "  ensures (= result (* value 2))\n" +
    "  body\n" +
    "    * value 2\n";
  const res = lex("arithmetic.graft", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  assert.equal(res.diagnostics.length, 0);
  // Lossless reconstruction from tokens + trivia
  const reconstructed = res.tokens.map((t) => t.leadingTrivia + t.raw).join("") + res.trailingTrivia;
  assert.equal(reconstructed, src);
});

test("rejects UTF-8 BOM, invalid UTF-8, bare CR, and tabs outside strings", () => {
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("module a\n", "utf8")]);
  assert.equal(lex("a.graft", bom, DEFAULT_PROFILE).diagnostics[0]?.code, "E_SYNTAX");

  const badUtf8 = Buffer.from([0x6d, 0xff, 0x0a]);
  assert.equal(lex("a.graft", badUtf8, DEFAULT_PROFILE).diagnostics[0]?.code, "E_SYNTAX");

  const bareCr = Buffer.from("module a\rexport x\n", "utf8");
  assert.equal(lex("a.graft", bareCr, DEFAULT_PROFILE).diagnostics[0]?.code, "E_LAYOUT");

  const tab = Buffer.from("module a\n\tdefn f [] -> Int ! pure\n", "utf8");
  assert.equal(lex("a.graft", tab, DEFAULT_PROFILE).diagnostics[0]?.code, "E_LAYOUT");
});

test("handles CRLF, escaped surrogate pairs as 1 scalar, and rejects unpaired surrogates / raw control chars", () => {
  const ok = lex("t.graft", Buffer.from('module t\r\n"\\ud83d\\ude00"\r\n', "utf8"), DEFAULT_PROFILE);
  assert.equal(ok.diagnostics.length, 0);
  const strTok = ok.tokens.find((t) => t.kind === "string");
  assert.ok(strTok);
  assert.equal(strTok.stringValue, "\u{1F600}");
  assert.equal(strTok.scalarCount, 1);

  const highOnly = lex("t.graft", Buffer.from('"\\ud83d"', "utf8"), DEFAULT_PROFILE);
  assert.equal(highOnly.diagnostics[0]?.code, "E_STRING");

  const lowOnly = lex("t.graft", Buffer.from('"\\ude00"', "utf8"), DEFAULT_PROFILE);
  assert.equal(lowOnly.diagnostics[0]?.code, "E_STRING");

  const rawCtrl = lex("t.graft", Buffer.from('"a\u0001b"', "utf8"), DEFAULT_PROFILE);
  assert.equal(rawCtrl.diagnostics[0]?.code, "E_STRING");

  const rawNewline = lex("t.graft", Buffer.from('"a\nb"', "utf8"), DEFAULT_PROFILE);
  assert.equal(rawNewline.diagnostics[0]?.code, "E_STRING");
});

test("distinguishes -0, negative ints, unary/binary -, hyphenated names, and rejects leading zeros", () => {
  const res = lex("n.graft", Buffer.from("-0 -42 - balance-2 0 9007199254740993", "utf8"), DEFAULT_PROFILE);
  assert.equal(res.diagnostics.length, 0);
  const kinds = res.tokens.map((t) => [t.kind, t.raw, t.intValue]);
  assert.deepEqual(kinds, [
    ["int", "-0", 0n],
    ["int", "-42", -42n],
    ["operator", "-", undefined],
    ["name", "balance-2", undefined],
    ["int", "0", 0n],
    ["int", "9007199254740993", 9007199254740993n],
  ]);

  const leadingZero = lex("n.graft", Buffer.from("01", "utf8"), DEFAULT_PROFILE);
  assert.equal(leadingZero.diagnostics[0]?.code, "E_SYNTAX");

  const glued = lex("n.graft", Buffer.from("123abc", "utf8"), DEFAULT_PROFILE);
  assert.equal(glued.diagnostics[0]?.code, "E_SYNTAX");
});

test("enforces source byte limit and int literal bit limit", () => {
  const tinyProfile = { ...DEFAULT_PROFILE, maxSourceBytes: 10, maxIntLiteralBits: 8 };
  const tooBig = lex("big.graft", Buffer.from("module verylongname\n", "utf8"), tinyProfile);
  assert.equal(tooBig.diagnostics[0]?.code, "E_LIMIT");

  const bigInt = lex("big.graft", Buffer.from("1000", "utf8"), { ...DEFAULT_PROFILE, maxIntLiteralBits: 8 });
  assert.equal(bigInt.diagnostics[0]?.code, "E_LIMIT");
});
