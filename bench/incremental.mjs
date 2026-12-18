import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { checkPackage, PackageCache } from '../dist/src/package.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';

// Same edits, same file reads, alternating order. Do not gate on wall time.
for (const name of ['compiler', 'seed']) {
  const cache = new PackageCache();
  const file = resolve(`bootstrap/${name}.slop`);
  const original = await readFile(file, 'utf8');
  const samples = [[], []];
  for (let i = 0; i < 9; i++) {
    const overlay = new Map([[file, Buffer.from(`${original}\n; edit ${i}\n`)]]);
    const results = [];
    for (const j of i % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      results[j] = await checkPackage('bootstrap', DEFAULT_PROFILE, j ? cache : undefined, overlay);
      if (i > 1) samples[j].push(performance.now() - start);
    }
    assert.equal(results[0].exitCode, 0);
    assert.deepEqual(results[0].diagnostics, results[1].diagnostics);
    assert.deepEqual(results[0].modules.map(m => m.ir), results[1].modules.map(m => m.ir));
  }
  if (name === 'compiler') assert.equal(cache.reused.length, cache.slots.size - 1);
  const [clean, warm] = samples.map(xs => xs.sort((a,b) => a-b)[3].toFixed(1));
  console.log(`${name}: ${cache.reused.length}/${cache.slots.size} reused; median of 7 clean ${clean}ms, incremental ${warm}ms`);
}
