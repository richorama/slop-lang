import test from "node:test";
import assert from "node:assert/strict";
import { LineIndex, makeDiagnostic, type Diagnostic } from "../src/diagnostics.js";
import { DEFAULT_PROFILE, validateProfile, type BuildProfile } from "../src/profile.js";

test("LineIndex converts UTF-8 byte offsets to 1-based scalar and 0-based UTF-16 positions", () => {
  // Line 1: "a" (1B) + "é" (2B, 1 scalar, 1 utf16) + "😀" (4B, 1 scalar, 2 utf16) + "b" (1B) + "\r\n" (2B)
  // Line 2: "x" (1B)
  const text = "a\u00e9\u{1F600}b\r\nx";
  const bytes = Buffer.from(text, "utf8");
  const idx = new LineIndex(bytes, text);

  // 'a' at byte 0
  assert.deepEqual(idx.positionAtByte(0), { line: 1, column: 1, utf16Column: 0 });
  // 'é' at byte 1
  assert.deepEqual(idx.positionAtByte(1), { line: 1, column: 2, utf16Column: 1 });
  // '😀' at byte 3
  assert.deepEqual(idx.positionAtByte(3), { line: 1, column: 3, utf16Column: 2 });
  // 'b' at byte 7 (after 4-byte emoji -> scalar col 4, utf16 col 4!)
  assert.deepEqual(idx.positionAtByte(7), { line: 1, column: 4, utf16Column: 4 });
  // 'x' on line 2 at byte 10 (after 'b' at 7 and '\r\n' at 8..10)
  assert.deepEqual(idx.positionAtByte(10), { line: 2, column: 1, utf16Column: 0 });
});

test("LineIndex builds half-open ByteSpan with display positions", () => {
  const text = "ab\ncd";
  const idx = new LineIndex(Buffer.from(text, "utf8"), text);
  const span = idx.span("demo.slop", 3, 5);
  assert.equal(span.file, "demo.slop");
  assert.equal(span.startByte, 3);
  assert.equal(span.endByte, 5);
  assert.equal(span.startLine, 2);
  assert.equal(span.startColumn, 1);
  assert.equal(span.endLine, 2);
  assert.equal(span.endColumn, 3);
});

test("makeDiagnostic preserves code, severity, ownerId, and related locations", () => {
  const idx = new LineIndex(Buffer.from("defn a\ndefn b\n", "utf8"), "defn a\ndefn b\n");
  const d: Diagnostic = makeDiagnostic({
    code: "E_DUPLICATE_ID",
    severity: "error",
    message: "Duplicate declaration ID",
    span: idx.span("m.slop", 7, 13),
    ownerId: "018f0000-0000-7000-8000-000000000001",
    related: [{ message: "First declared here", span: idx.span("m.slop", 0, 6) }],
  });
  assert.equal(d.code, "E_DUPLICATE_ID");
  assert.equal(d.severity, "error");
  assert.equal(d.ownerId, "018f0000-0000-7000-8000-000000000001");
  assert.equal(d.related?.length, 1);
  assert.equal(d.related?.[0]?.span.startLine, 1);
});

test("DEFAULT_PROFILE validates cleanly and invalid profiles are rejected", () => {
  assert.doesNotThrow(() => validateProfile(DEFAULT_PROFILE));

  const zeroFuel: BuildProfile = { ...DEFAULT_PROFILE, maxFuel: 0 };
  assert.throws(() => validateProfile(zeroFuel), /maxFuel/);

  const infDepth: BuildProfile = { ...DEFAULT_PROFILE, maxCallDepth: Number.POSITIVE_INFINITY };
  assert.throws(() => validateProfile(infDepth), /maxCallDepth/);

  const hugeIntBits: BuildProfile = { ...DEFAULT_PROFILE, maxIntBits: 1_000_000_000 };
  assert.throws(() => validateProfile(hugeIntBits), /maxIntBits/);
});

test("LineIndex checkpoints preserve scalar and UTF-16 columns across wide rows and CRLF", () => {
  const text = "a".repeat(127) + "🌱" + "é中😀a".repeat(90) + "\r\n" + "y".repeat(510) + "\n🌍";
  const index = new LineIndex(Buffer.from(text), text);
  const expected = [{ line: 1, column: 1, utf16Column: 0 }];
  for (const c of text) {
    const { line, column, utf16Column } = expected.at(-1)!;
    const pos = c === "\n" ? { line: line + 1, column: 1, utf16Column: 0 }
      : { line, column: column + 1, utf16Column: utf16Column + c.length };
    // Interior byte positions round forward to the next scalar boundary.
    for (let i = 0; i < Buffer.byteLength(c); i++) expected.push(pos);
  }
  for (let i = expected.length - 1; i >= 0; i--) assert.deepEqual(index.positionAtByte(i), expected[i]);
  const exact = "x".repeat(1024);
  assert.deepEqual(new LineIndex(Buffer.from(exact), exact).positionAtByte(2048), { line: 1, column: 1025, utf16Column: 1024 });
});
