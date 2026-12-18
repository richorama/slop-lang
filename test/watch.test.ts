import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { checkPackage, PackageCache } from '../src/package.js';
import { DEFAULT_PROFILE } from '../src/profile.js';

test('cached checks agree with fresh checks across edits, failures and recovery', async () => {
  const cache = new PackageCache();
  const file = join(process.cwd(), 'examples/commerce/pricing.slop');
  const text = await readFile(file, 'utf8');
  for (const edit of [text, text, text.replace('export Order discounted', 'export Order'), 'module',
    text.replace('000401', '000405'), text.replace('Some amount', 'Some true'), text, text + '\n']) {
    const overlay = new Map([[file, Buffer.from(edit)]]);
    const run = (c?: PackageCache) => checkPackage('examples/commerce', DEFAULT_PROFILE, c, overlay);
    const result = await run(cache);
    assert.deepEqual(result, await run());
  }
  assert.deepEqual(cache.reused, ['shipping']);
  await checkPackage('examples/commerce', {...DEFAULT_PROFILE, maxSourceBytes: 200}, cache);
  assert.deepEqual(cache.reused, []);
});

for (const pkg of [true, false]) test(`watch --test recovers (${pkg ? 'package' : 'file'})`, {timeout: 15000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'slop-watch-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  await cp('examples/commerce', root, {recursive:true});
  const file = join(root, 'pricing.slop');
  const text = await readFile(file, 'utf8');
  const child = spawn(process.execPath, ['dist/src/cli.js', 'watch', pkg ? root : file, '--test', '--json']);
  t.after(() => { child.kill(); });
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const next = async () => { const line = await lines.next(); assert.ok(!line.done); return JSON.parse(line.value); };
  const first = await next();
  assert.equal(first.tests.passed, pkg ? 5 : 1);
  await writeFile(file, 'module');
  assert.equal((await next()).ok, false);
  await rm(file);
  assert.equal((await next()).diagnostics[0].code, 'E_IO');
  await writeFile(file, text.replace('discount 101', 'discount 100'));
  const failed = await next();
  assert.equal(failed.tests.failed, 1);
  assert.deepEqual(failed.reused, pkg ? ['shipping'] : []);
  await writeFile(file, text);
  const fixed = await next();
  assert.equal(fixed.revision, first.revision);
  assert.equal(fixed.ok, true);
});
