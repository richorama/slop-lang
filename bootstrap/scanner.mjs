// Differential check only. Neither the token stream nor the reference lexer
// is available to the Slop compiler when it builds the next generation.
import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import { lex } from '../dist/src/lexer.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';

export async function checkScanner({ tokenize, locate }) {
  let files = 0, lines = 0, tokens = 0;
  function compare(file, text) {
    const expected = lex(file, Buffer.from(text), DEFAULT_PROFILE);
    assert.deepEqual(expected.diagnostics, [], file);
    const rows = text.split('\n');
    const spans = locate(text);
    assert.equal(spans.length, rows.length, `${file}: line count`);
    const byLine = rows.map(() => []);
    for (const token of expected.tokens) byLine[token.span.startLine - 1].push(token);
    for (const [i, row] of rows.entries()) {
      const actual = tokenize(row);
      const label = `${file}:${i + 1}`;
      assert.deepEqual(actual._words, byLine[i].map(t => t.raw), `${label}: raw tokens`);
      assert.deepEqual(spans[i], byLine[i].map(({ kind, raw, span }) => ({
        _kind: kind,
        _raw: raw,
        _start$byte: BigInt(span.startByte), _end$byte: BigInt(span.endByte),
        _start$column: BigInt(span.startColumn), _end$column: BigInt(span.endColumn),
      })), `${label}: source spans`);
      if (byLine[i].length) {
        assert.equal(actual._indent, BigInt(byLine[i][0].lineIndent), `${label}: indentation`);
      }
    }
    lines += rows.length;
    tokens += expected.tokens.length;
  }
  for await (const file of glob(['examples/**/*.slop', 'bootstrap/*.slop'])) {
    compare(file, await readFile(file, 'utf8'));
    files++;
  }
  assert.ok(files > 2, 'missing Slop fixtures');
  console.log(`Scanner: ${tokens} token spellings, kinds, spans and indentation agree across ${lines} lines in ${files} files`);
  compare('scanner-cases', [
    '  ; entirely ignored 🌍', '',
    '  defn f [xs: Vec<Result<Int, Option<Bool>>>] -> Int ! pure',
    '    and (<= -2 n) (>= n 1) (!= n 0) ; <ignored>',
    '  _ x0 x1: :field2 a3.b4 true false unit 0 -0 -12 345',
    '  + - * < > = != <= >= -> ( ) [ ] , !',
    '  "é é 界 🌍"    next ; café',
    String.raw`    [";🌍<>", "a\"b", "\\", "\u003e"] ; trailing comment`,
  ].join('\r\n'));
}
