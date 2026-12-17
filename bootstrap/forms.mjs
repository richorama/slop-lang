// Project the reference CST onto the Slop representation. These lines and
// nodes never enter the Slop parser. Consume every reference line exactly once.
import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import { buildLogicalLines, parseSource } from '../dist/src/parser.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';
import { flatten } from './arena.mjs';

function project(cst) {
  const roots = buildLogicalLines(cst.tokens, DEFAULT_PROFILE, []);
  let next = 0;
  function tree(node, line, forms) {
    next++;
    let { kind } = node;
    const { tokens, children } = line;
    const end = tokens.at(-1).span.endByte;
    const fits = e => e.span.endByte <= end;
    let expr, body = [];
    const either = e => { if (fits(e)) expr = e; else body = [e]; };
    switch (kind) {
      case 'ModuleDecl': case 'ExportDecl': case 'UseDecl': case 'RecordFieldDecl':
      case 'EnumCaseDecl': case 'IdClause': break;
      case 'RecordDecl': body = [node.idClause, ...node.fields].filter(Boolean); break;
      case 'EnumDecl': body = [node.idClause, ...node.cases].filter(Boolean); break;
      case 'DefnDecl': body = [node.idClause, ...node.requires, ...node.ensures,
        ...node.rejects.map(r => ({ ...r, kind: 'RejectClause' })), node.body].filter(Boolean); break;
      case 'RequiresClause': case 'EnsuresClause': case 'RejectClause': either(node.predicate); break;
      case 'ExampleDecl': case 'BodyClause': case 'Else': body = [node.expr]; break;
      case 'LetExpr': either(node.init); body.push(node.body); break;
      case 'IfExpr': expr = node.condition; body = [node.thenBranch, node.elseBranch]; break;
      case 'MatchExpr': expr = node.subject; body = node.arms; break;
      case 'MatchArm': case 'FnExpr': body = [node.body]; break;
      case 'CondExpr': body = [...node.cases, { kind: 'Else', expr: node.elseBranch, span: node.elseBranch.span }]; break;
      case 'CondCase': expr = node.predicate; body = [node.value]; break;
      case 'FieldInit': either(node.value); break;
      default:
        if (fits(node)) { kind = 'Inline'; expr = node; }
        else if (kind === 'RecordInitExpr') body = node.fields;
        else if (kind === 'WithExpr') { expr = node.target; body = node.updates; }
        else {
          assert.equal(kind, 'CallExpr');
          const args = node.args.filter(fits);
          expr = args.length ? { ...node, args, span: { ...node.span, endByte: end } } : node.callee;
          body = node.args.slice(args.length);
        }
    }
    assert.equal(body.length, children.length, kind);
    const ids = body.map((e, i) => tree(e, children[i], forms));
    const header = tokens.filter(t => !expr || t.span.endByte <= expr.span.startByte).map(t => t.raw);
    const id = BigInt(forms.length);
    forms.push({ kind, header, children: ids, 'start-byte': BigInt(tokens[0].span.startByte),
      'end-byte': BigInt(node.span.endByte), expr: expr ? flatten(expr) :
        { nodes: [], root: -1n, error: '', 'start-byte': 0n, 'end-byte': 0n } });
    return id;
  }
  const nodes = [cst.moduleDecl, ...cst.uses, ...cst.exports, ...cst.declarations];
  assert.equal(nodes.length, roots.length);
  return nodes.map((node, i) => {
    const forms = [];
    tree(node, roots[i], forms);
    return { next: BigInt(next), forms, error: '', byte: 0n };
  });
}

export async function checkForms({ locate, layout, parser, checked }) {
  let files = 0, roots = 0, total = 0, nodes = 0;
  async function compare(file, text) {
    const out = layout(locate(text));
    assert.equal(out.error, '', file);
    const program = parser['read-program'](out.lines);
    assert.equal(program.error, '', `${file} at ${program.byte}`);
    const ref = parseSource(file, Buffer.from(text), DEFAULT_PROFILE);
    assert.deepEqual(ref.diagnostics, [], file);
    const expected = project(ref.cst);
    assert.equal(program.decls.length, expected.length, file);
    let i = 0n;
    for (const [j, d] of program.decls.entries()) {
      const label = `${file} declaration ${j}`;
      assert.deepEqual(d, expected[j], label);
      // Keep the reference build within a single call's fuel budget.
      assert.deepEqual(await checked['read-decl'](out.lines, i), d, `checked ${label}`);
      i = d.next;
      total += d.forms.length;
      nodes += d.forms.reduce((n, f) => n + f.expr.nodes.length, 0);
      roots++;
    }
    assert.equal(i, BigInt(out.lines.length));
    files++;
  }
  for await (const file of glob(['examples/**/*.slop', 'bootstrap/*.slop'])) {
    await compare(file, await readFile(file, 'utf8'));
  }
  console.log(`Programs: ${files} files, ${roots} roots, ${total} forms and ${nodes} expression nodes agree without reference boundaries`);
  await compare('blocks', `module blocks
example "branches"
  let x: Int = 1
    cond
      case > x 0
        with p
          :key
            + x 2
      else
        match value
          case Ok (Some n)
            n
          case _
            0
`);
  const def = 'defn f [] -> Int ! pure\n';
  for (const body of ['', 'module b', 'other', 'example bad', 'example "x"\n  if true\n    1',
    'export x\nuse lib [x]', 'record R\n  x Int', def + '  requires true', def + '  accept\n    1',
    def + '  reject E.A when true\n  body\n    1', def + '  body\n    1\n  ensures true',
    def + '  body\n    cond\n      case true\n        1', def + '  body\n    + 1 ()']) {
    const text = body ? `module a\n${body}\n` : '';
    assert.ok(parseSource('bad', Buffer.from(text), DEFAULT_PROFILE).diagnostics.length, text);
    const lines = layout(locate(text)).lines;
    const result = parser['read-program'](lines);
    assert.ok(result.error, body);
    assert.deepEqual(result.decls, []);
    assert.deepEqual(await checked['read-program'](lines), result);
  }
}
