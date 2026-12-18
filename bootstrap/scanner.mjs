// Differential check only. Neither the token stream nor the reference lexer
// is available to the Slop compiler when it builds the next generation.
import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import { lex } from '../dist/src/lexer.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';

export function entry(kind, raw, span) {
  return {
    kind, raw,
    'start-byte': BigInt(span.startByte), 'end-byte': BigInt(span.endByte),
    'start-column': BigInt(span.startColumn), 'end-column': BigInt(span.endColumn),
  };
}

export async function checkScanner({ tokenize, locate, checkedLocate }) {
  let files = 0, lines = 0, tokens = 0;
  async function compare(file, text, codes = []) {
    const bytes = Buffer.from(text);
    const expected = lex(file, bytes, DEFAULT_PROFILE);
    assert.deepEqual(expected.diagnostics.map(d => d.code), codes, `${file}: reference diagnostics`);
    const rows = text.split('\n');
    const spans = locate(text);
    assert.deepEqual(await checkedLocate(text), spans, `${file}: checked vs standalone scanner`);
    assert.equal(spans.length, rows.length, `${file}: line count`);
    const byLine = rows.map(() => []);
    for (const token of expected.tokens) byLine[token.span.startLine - 1].push(token);
    // Slop emits one error marker in place of the bad token. The reference
    // can report both a partial string token and a diagnostic at that range.
    const markers = rows.map(() => []);
    for (const { code, span } of expected.diagnostics) {
      const raw = bytes.subarray(span.startByte, span.endByte).toString();
      markers[span.startLine - 1].push(entry(code, raw, span));
    }
    for (const [i, row] of rows.entries()) {
      const label = `${file}:${i + 1}`;
      const valid = byLine[i].filter(t => !markers[i].some(m => m['start-byte'] === BigInt(t.span.startByte)));
      const entries = valid.map(t => entry(t.kind, t.raw, t.span)).concat(markers[i]);
      entries.sort((a, b) => Number(a['start-byte'] - b['start-byte']));
      assert.deepEqual(spans[i], entries, `${label}: tokens and errors`);
      if (!markers[i].length) {
        const actual = tokenize(row);
        assert.deepEqual(actual.words, valid.map(t => t.raw), `${label}: raw tokens`);
        if (valid.length) assert.equal(actual.indent, BigInt(valid[0].lineIndent), `${label}: indentation`);
      }
    }
    lines += rows.length;
    tokens += expected.tokens.length;
  }
  for await (const file of glob(['examples/**/*.slop', 'bootstrap/*.slop'])) {
    await compare(file, await readFile(file, 'utf8'));
    files++;
  }
  assert.ok(files > 2, 'missing Slop fixtures');
  console.log(`Scanner: ${tokens} token spellings, kinds, spans and indentation agree across ${lines} lines in ${files} files`);
  await compare('scanner-cases', [
    '  ; entirely ignored 🌍', '',
    '  defn f [xs: Vec<Result<Int, Option<Bool>>>] -> Int ! pure',
    '    and (<= -2 n) (>= n 1) (!= n 0) ; <ignored>',
    '  _ x0 x1: :field2 a3.b4 true false unit 0 -0 -12 345',
    '  + - * < > = != <= >= -> ( ) [ ] , !',
    '  "é é 界 🌍"    next ; café',
    String.raw`    [";🌍<>", "a\"b", "\\", "\u003e"] ; trailing comment`,
  ].join('\r\n'));
  await compare('ordinary', '  x y   (z)\n;\n<\n>\n\n   \n  x  \n');
  await compare('wide', 'x '.repeat(256) + '\n' + 'x "hello" '.repeat(256));
  // One large token per line, not a large number of short quoted tokens.
  for (const piece of ['aa', 'a ', '\\"', '🌍;']) {
    await compare('literal', '"' + piece.repeat(1024) + '"');
  }
  await compare('quoted-punctuation', String.raw`  ["a <b> , () ;","\\","\"🌍;"] ; "ignored"`);
  await compare('open-literal', 'x "' + '🌍; '.repeat(256) + '\r\n  next', ['E_STRING']);
  await compare('spacing', '   " "  " " x  ; end\r\n  x x x  \r\n   "open', ['E_STRING']);
  await compare('lone-quote', '"\n  next', ['E_STRING']);
  await compare('numbers', '  01 -02 3oops -4oops 0 -0 42 ; ignored 01', Array(4).fill('E_SYNTAX'));
  await compare('layout', '\t  name\t: :key ; ignored\t', ['E_LAYOUT', 'E_LAYOUT', 'E_SYNTAX']);
  await compare('recover', '  "🌍"  "a;\\"\r\n  next\n  "open', ['E_STRING', 'E_STRING']);
  console.log('Diagnostics: error codes, ranges and recovery agree on malformed input');
}
