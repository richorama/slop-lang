// Differential check only. Neither the token stream nor the reference lexer
// is available to the Slop compiler when it builds the next generation.
import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import { lex } from '../dist/src/lexer.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';

export async function checkScanner(tokenize) {
  let files = 0, lines = 0, tokens = 0;
  function compare(file, text) {
    const expected = lex(file, Buffer.from(text), DEFAULT_PROFILE);
    assert.deepEqual(expected.diagnostics, [], file);
    const rows = text.split('\n');
    const byLine = rows.map(() => []);
    for (const token of expected.tokens) byLine[token.span.startLine - 1].push(token);
    for (const [i, row] of rows.entries()) {
      const actual = tokenize(row);
      const label = `${file}:${i + 1}`;
      assert.deepEqual(actual._words, byLine[i].map(t => t.raw), `${label}: raw tokens`);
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
  console.log(`Scanner: ${tokens} raw tokens and indentation agree across ${lines} lines in ${files} files`);
  compare('scanner-cases', [
    '  ; entirely ignored', '',
    '  defn f [xs: Vec<Result<Int, Option<Bool>>>] -> Int ! pure',
    '    and (<= -2 n) (>= n 1) (!= n 0) ; <ignored>',
    String.raw`    [";🌍<>", "a\"b", "\\", "\u003e"] ; trailing comment`,
  ].join('\r\n'));
}
