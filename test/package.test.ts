import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { buildFile, checkProject, runExamples } from "../src/build.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

async function temporary(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-project-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("commerce package exports cross-module records and enums to a strict TS consumer", async t => {
  const dir = await temporary(t);
  const out = path.join(dir, "out");
  const result = await buildFile("examples/commerce", out);
  assert.ok(result.manifest, JSON.stringify(result.diagnostics));
  assert.deepEqual(result.manifest.modules?.map(m => m.name), ["pricing", "shipping", "checkout"]);
  assert.equal(result.manifest.exports.find(e => e.name === "quote")?.module, "checkout");
  assert.equal(result.manifest.evidence.examples, "not-run");
  const examples = await runExamples("examples/commerce");
  assert.equal(examples.revision, result.manifest.revision);
  assert.equal(examples.passed, 5);
  assert.equal(examples.failed, 0);
  for (const mod of result.manifest.modules!) {
    const code = await fs.readFile(path.join(out, `${mod.name}.internal.mjs`), "utf8");
    assert.doesNotMatch(code, /__slopExamples/);
  }
  await fs.writeFile(path.join(dir, "consumer.mts"), `
import { slop, type Quote } from './out/checkout.mjs';
import type { Order } from './out/pricing.mjs';
import type { DeliveryError } from './out/shipping.mjs';
declare const order: Order;
const result = await slop.quote(order);
if (result.tag === 'Ok') {
  const q: Quote = result.value;
  const cost: bigint = q.delivery;
} else {
  const error: DeliveryError = result.error;
}
// @ts-expect-error must use bigint even for types from another module
await slop.quote({ ...order, tax: 42 });
`);
  await promisify(execFile)(path.resolve("node_modules/.bin/tsc"), [
    "--noEmit", "--strict", "--target", "ES2024", "--module", "NodeNext", "consumer.mts",
  ], { cwd: dir });
});

test("package revision covers the manifest and every listed source, not unrelated files", async t => {
  const dir = await temporary(t);
  await fs.cp("examples/commerce", dir, { recursive: true });
  const revision = async () => (await checkProject(dir)).revision;
  const original = await revision();
  assert.ok(original);
  await fs.writeFile(path.join(dir, "ignored.slop"), "not even parsed");
  assert.equal(await revision(), original);
  await fs.appendFile(path.join(dir, "pricing.slop"), "\n");
  const edited = await revision();
  assert.ok(edited && edited !== original);
  await fs.appendFile(path.join(dir, "slop.json"), "\n");
  const changedManifest = await revision();
  assert.ok(changedManifest && changedManifest !== edited);
});

test("package validation rejects malformed and conflicting inputs before publication", async t => {
  const dir = await temporary(t);
  await fs.writeFile(path.join(dir, "a.slop"), "module a\n");
  await fs.symlink(dir, path.join(dir, "nested"));
  await fs.writeFile(path.join(dir, "runtime.slop"), "module slop-runtime\n");
  const manifest = path.join(dir, "slop.json");
  const out = path.join(dir, "out");
  for (const [text, code] of [
    ['{"language":"0.5","modules":{"a":"a.slop","\\u0061":"a.slop"}}', "E_SYNTAX"],
    ['{"language":"0.5","modules":{"a":"a.slop"},"extra":true}', "E_SYNTAX"],
    ['{"language":"0.5","modules":{"a":"a.slop","b":"a.slop"}}', "E_SYNTAX"],
    ['{"language":"0.5","modules":{"a":"nested/a.slop"}}', "E_SYNTAX"],
    ['{"language":"0.5","modules":{"wrong":"a.slop"}}', "E_NAME"],
    ['{"language":"0.5","modules":{"slop-runtime":"runtime.slop"}}', "E_NAME"],
    ['{"language":"0.5","modules":{"a":"a.slop","a.internal":"b.slop"}}', "E_NAME"],
  ] as const) {
    await fs.writeFile(manifest, text);
    const build = await buildFile(dir, out);
    assert.equal(build.exitCode, 1, text);
    assert.equal(build.diagnostics[0]?.code, code, text);
    await assert.rejects(fs.stat(out), { code: "ENOENT" });
  }
  await fs.writeFile(manifest, '{"language":"0.5","modules":{"a":"a.slop"}}');
  await fs.appendFile(path.join(dir, "a.slop"), "use b [other]\n");
  assert.equal((await checkProject(dir)).diagnostics[0]?.code, "E_NAME");
});

test("similarly named dependencies resolve independently and share the caller depth budget", async t => {
  const dir = await temporary(t);
  const modules = { main: "main.slop", "a.b": "one.slop", "a-b": "two.slop" };
  await fs.writeFile(path.join(dir, "slop.json"), JSON.stringify({ language: "0.5", modules }));
  for (const [moduleName, fn, n] of [["a.b", "one", 1], ["a-b", "two", 2]] as const) {
    await fs.writeFile(path.join(dir, modules[moduleName]), `module ${moduleName}
export ${fn}
defn ${fn} [x: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-00000000050${n}"
  body
    + x ${n}
`);
  }
  await fs.writeFile(path.join(dir, "main.slop"), `module main
use a.b [one]
use a-b [two]
export sum
defn sum [x: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000503"
  body
    + (one x) (two x)
example "both dependencies"
  = (sum 1) 5
`);
  const profile = { ...DEFAULT_PROFILE, maxCallDepth: 1 };
  assert.equal((await runExamples(dir)).passed, 1);
  assert.equal((await runExamples(dir, profile)).results[0]?.failureCode, "R_DEPTH");
  const out = path.join(dir, "out");
  const build = await buildFile(dir, out, profile);
  assert.ok(build.ok, JSON.stringify(build.diagnostics));
  const { slop } = await import(pathToFileURL(path.join(out, "main.mjs")).href);
  await assert.rejects(slop.sum(1n), { code: "R_DEPTH" });
});
