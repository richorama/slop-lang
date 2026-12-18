import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { checkSource } from '../src/build.js';

function session(args: string[], ...messages: object[]) {
  const input = [{ id: 0, method: 'initialize', params: { capabilities: {} } }, { method: 'initialized', params: {} },
    ...messages, { id: 9, method: 'shutdown' }, { method: 'exit' }].map(message => {
      const json = JSON.stringify({ jsonrpc: '2.0', ...message });
      return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
    }).join('');
  let output = execFileSync(process.execPath, ['dist/src/cli.js', 'lsp', ...args], { input, timeout: 10000 });
  const replies = [];
  while (output.length) {
    const end = output.indexOf('\r\n\r\n');
    const header = output.toString('ascii', 0, end);
    assert.match(header, /^Content-Length: \d+$/);
    const next = end + 4 + Number(header.slice(16));
    replies.push(JSON.parse(output.toString('utf8', end + 4, next)));
    output = output.subarray(next);
  }
  assert.equal(replies.shift().result.capabilities.textDocumentSync.change, 1);
  assert.deepEqual(replies.pop(), { jsonrpc: '2.0', id: 9, result: null });
  return replies;
}
const open = (uri: string, text: string) => ({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'slop', version: 1, text } } });
const change = (uri: string, version: number, text: string) => ({ method: 'textDocument/didChange', params: { textDocument: { uri, version }, contentChanges: [{ text }] } });
const close = (uri: string) => ({ method: 'textDocument/didClose', params: { textDocument: { uri } } });

test('LSP frames count bytes; ranges count UTF-16, stale changes ignored, formatting uses the latest buffer', () => {
  const uri = pathToFileURL('draft file.slop').href;
  const first = 'module draft\nexample "test"\n  = "😎" missing\n';
  const source = 'module   draft\n; 😎';
  const format = { id: 2, method: 'textDocument/formatting', params: { textDocument: { uri } } };
  const [bad, good, edits, cleared] = session([], open(uri, first), change(uri, 3, source), change(uri, 2, first), format, close(uri));
  assert.deepEqual(bad.params.diagnostics[0].range, { start: { line: 2, character: 9 }, end: { line: 2, character: 16 } });
  assert.deepEqual(good.params, {uri, version: 3, diagnostics: []});
  assert.equal(edits.result[0].newText, 'module draft\n; 😎\n');
  assert.deepEqual(edits.result[0].range.end, { line: 1, character: 4 });
  assert.deepEqual(cleared.params.diagnostics, []);
});

test('unsaved export changes recheck open importers and closing discards the overlay', () => {
  const file = (name: string) => `examples/commerce/${name}.slop`;
  const uri = (name: string) => pathToFileURL(file(name)).href;
  const text = (name: string) => readFileSync(file(name), 'utf8');
  const reports = session(['--stdio'], open(uri('checkout'), text('checkout')), open(uri('pricing'), text('pricing')),
    change(uri('pricing'), 2, text('pricing').replace('export Order discounted', 'export Order')), close(uri('pricing')))
    .map(r => r.params).filter(p => p.uri === uri('checkout'));
  assert.deepEqual(reports.map(p => p.diagnostics.length === 0), [true, true, false, true]);
  assert.match(reports[2].diagnostics[0].message, /does not export 'discounted'/);
});

test('suggest only unique nearby names', () => {
  const check = (params: string) => checkSource('a.slop', Buffer.from(`module a\ndefn f [${params}] -> Int ! pure\n  body\n    vlaue\n`)).diagnostics[0]!.message;
  assert.match(check('value: Int'), /Did you mean 'value'/);
  assert.doesNotMatch(check('value: Int, vlauex: Int'), /Did you mean/);
});
