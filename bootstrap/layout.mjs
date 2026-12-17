// Compare the actual TypeScript layout stage, including lines that would
// not by themselves be valid declarations or complete expressions.
import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import { lex } from '../dist/src/lexer.js';
import { buildLogicalLines } from '../dist/src/parser.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';
import { entry } from './scanner.mjs';

function reference(file, text) {
  const { tokens, diagnostics } = lex(file, Buffer.from(text), DEFAULT_PROFILE);
  const roots = diagnostics.length ? [] : buildLogicalLines(tokens, DEFAULT_PROFILE, diagnostics);
  if (diagnostics.length) {
    const { code, span } = diagnostics[0];
    return { lines: [], error: code, 'start-byte': BigInt(span.startByte), 'end-byte': BigInt(span.endByte) };
  }
  const lines = [];
  function visit(line, parent) {
    const id = BigInt(lines.length);
    lines.push({
      parent, indent: BigInt(line.indent), continued: line.spansMultiplePhysicalLines,
      tokens: line.tokens.map(t => entry(t.kind, t.raw, t.span)),
    });
    for (const child of line.children) visit(child, id);
  }
  for (const root of roots) visit(root, -1n);
  return { lines, error: '', 'start-byte': 0n, 'end-byte': 0n };
}

export async function checkLayout({ locate, layout, checkedLayout }) {
  async function compare(file, text, error = '') {
    const expected = reference(file, text);
    assert.equal(expected.error, error, `${file}: reference diagnostics`);
    const rows = locate(text);
    const actual = layout(rows);
    assert.deepEqual(actual, expected, `${file}: Slop vs reference layout`);
    assert.deepEqual(await checkedLayout(rows), expected, `${file}: checked layout`);
    return actual.lines;
  }
  let files = 0, lines = 0, roots = 0, continued = 0;
  for await (const file of glob(['examples/**/*.slop', 'bootstrap/*.slop'])) {
    const output = await compare(file, await readFile(file, 'utf8'));
    lines += output.length;
    roots += output.filter(l => l.parent === -1n).length;
    continued += output.filter(l => l.continued).length;
    files++;
  }
  assert.ok(files > 3 && roots > 0 && continued > 0, 'missing layout fixtures');
  console.log(`Layout: ${lines} logical lines, ${roots} roots and ${continued} continued line(s) agree across ${files} files`);

  const blocks = n => Array.from({ length: n }, (_, i) => '  '.repeat(i) + 'x').join('\n');
  const groups = n => '(['.repeat(n) + 'x' + '])'.repeat(n);
  await compare('empty', '  ; comment\r\n\r\n ');
  await compare('siblings', 'a\n  b\n    c\n      d\n  e\n    f\n  g\nh\n  i');
  await compare('continued', ['a', '  (f [', '   ; ignored 🌍', '', ' "[;]",', '   (g x)', '])', '    h', '  i'].join('\r\n'));
  await compare('many-lines', 'f\n  x\n'.repeat(700));
  await compare('long-continuation', 'f (g\n' + ' x\n'.repeat(2048) + ')\n  y');
  await compare('deep-dedent', blocks(128) + '\n' + '  '.repeat(125) + 'y');
  await compare('deep-groups', groups(64));
  await compare('too-many-blocks', blocks(129), 'E_LIMIT');
  await compare('too-many-groups', groups(65), 'E_LIMIT');
  for (const text of ['  first', 'a\n b', 'a\n    b', 'a\n  b\n    c\n d', 'a\n\tb']) {
    await compare('bad-indent', text, 'E_LAYOUT');
  }
  for (const text of ['f )', 'x\n  ]', 'f [1,\n  2\n; end', 'a (\n   x', 'a\n  01']) {
    await compare('bad-syntax', text, 'E_SYNTAX');
  }
  await compare('bad-string', 'a\n  "🌍', 'E_STRING');
  console.log('Layout: blank rows, CRLF, 1,400 lines, 2,048 continuations, nesting limits and error ranges checked');
}
