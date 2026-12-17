// Oracle only: compare postorder IDs and source ranges, not decoded values.
import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import { parseSource } from '../dist/src/parser.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';

const range = span => ({ 'start-byte': BigInt(span.startByte), 'end-byte': BigInt(span.endByte) });
const atoms = new Set(['IntLitExpr', 'StringLitExpr', 'BoolLitExpr', 'UnitLitExpr', 'RefExpr']);

// Require coverage for every single-line expression, including record fields.
function flatten(expr) {
  const nodes = [];
  function visit(e) {
    let items = [], raw = e.token?.raw ?? '';
    if (e.kind === 'CallExpr') items = [e.callee, ...e.args];
    else if (e.kind === 'VectorExpr') items = e.elements;
    else if (e.kind === 'RecordInitExpr') { items = e.fields; raw = e.nameToken.raw; }
    else if (e.kind === 'FieldInit') { items = [e.value]; raw = e.keywordToken.raw; }
    else if (e.kind === 'FieldExpr') { items = [e.target]; raw = e.fieldToken.raw; }
    else if (e.kind === 'WithExpr') items = [e.target, ...e.updates];
    else assert.ok(atoms.has(e.kind), `unexpected inline node: ${e.kind}`);
    const children = items.map(visit);
    const id = BigInt(nodes.length);
    nodes.push({ kind: e.kind, raw, ...range(e.span), children });
    return id;
  }
  const root = visit(expr);
  return { nodes, root, error: '', ...range(expr.span) };
}

export async function checkArena({ locate, parse, checkedParse }) {
  let count = 0, nodes = 0;
  async function compare(tokens, expected, label) {
    const actual = parse(tokens);
    assert.deepEqual(await checkedParse(tokens), actual, `${label}: checked vs standalone`);
    assert.deepEqual(actual, expected, `${label}: Slop vs reference`);
    count++;
    nodes += actual.nodes.length;
  }

  // Take maximal single-line expressions from real programs. Keep original
  // byte offsets; neither the reference tokens nor the tree go to the parser.
  for await (const file of glob(['examples/**/*.slop', 'bootstrap/*.slop'])) {
    const text = await readFile(file, 'utf8');
    const ref = parseSource(file, Buffer.from(text), DEFAULT_PROFILE);
    assert.deepEqual(ref.diagnostics, [], file);
    const rows = locate(text);
    async function walk(value) {
      if (!value || typeof value !== 'object') return;
      if (value.kind?.endsWith('Expr') && value.span.startLine === value.span.endLine) {
        const expected = flatten(value);
        const { startLine, startByte, endByte } = value.span;
        const xs = rows[startLine - 1].filter(t => t['start-byte'] >= startByte && t['end-byte'] <= endByte);
        await compare(xs, expected, `${file}:${startLine} byte ${startByte}`);
        return;
      }
      for (const child of Object.values(value)) await walk(child);
    }
    await walk(ref.cst.declarations);
  }
  assert.ok(count > 200, 'missing inline expression fixtures');
  console.log(`Arena: ${nodes} nodes from ${count} inline expressions agree on kind, spelling, byte range and ordered children`);

  const fixture = s => `module check\nexample "probe 🌍"\n  ${s}\n`;
  const nested = n => '('.repeat(n) + 'x' + ')'.repeat(n);
  for (const s of ['f', '(f)', '((f) x)', '[]', '[[], [unit, true], (f x)]',
    'Point :x 3 :y (+ 1 2)', 'field (Point :x -1) :x', 'with p :x 2 :y [3, 4]',
    'f (field (with (Point :x 3) :x 4) :x) (Point :x (g))',
    'f "🌍" -3 (g x.y) [false, unit] ; comment', 'f' + ' x'.repeat(512), nested(128)]) {
    const text = fixture(s);
    const ref = parseSource('inline.slop', Buffer.from(text), DEFAULT_PROFILE);
    assert.deepEqual(ref.diagnostics, [], s);
    await compare(locate(text)[2], flatten(ref.cst.declarations[0].expr), s);
  }
  for (const s of ['()', 'f )', 'a , b', '[1,]', '[,1]', '[1 2]', '[1,,2]', 'f (if x)',
    'P :x', 'P :x 1 y', 'field p', 'field p x', 'field p :x 1', 'with p', 'with p :x',
    'f 01', 'f "open', 'a\tb', nested(129)]) {
    const text = fixture(s);
    const ref = parseSource('bad.slop', Buffer.from(text), DEFAULT_PROFILE);
    const { code, span } = ref.diagnostics[0];
    await compare(locate(text)[2], { nodes: [], root: -1n, error: code, ...range(span) }, s);
  }
  await compare([], { nodes: [], root: -1n, error: 'E_SYNTAX', 'start-byte': 0n, 'end-byte': 0n }, 'empty');
  console.log('Arena: 512 arguments, 128 nested calls and malformed input checked');
}
