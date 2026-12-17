import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildFile } from "../src/build.js";

async function workspace(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "slop app "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function app(t: TestContext, source: string, fn: string) {
  const out = join(await workspace(t), "app");
  const built = await buildFile(resolve(source), out, undefined, fn);
  assert.ok(built.ok && built.manifest, JSON.stringify(built.diagnostics));
  const load = (file: string) => import(pathToFileURL(join(out, file)).href);
  const { server }: { server: Server } = await load("server.mjs");
  const { invoke } = await load("public/invoke.mjs");
  const { initial } = await load("public/entry.mjs");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/invoke`;
  async function check(body: string, status: number, expected: unknown) {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8" }, body });
    const text = await response.text();
    assert.equal(response.status, status, text);
    assert.deepEqual(JSON.parse(text), expected);
    assert.deepEqual(await invoke(body), { status, body: text });
  }
  return { check, url, initial, manifest: built.manifest, out };
}

test("app: package builds are reproducible, self-contained and preserve exact nested data", async t => {
  const { manifest, out, initial, check } = await app(t, "examples/commerce", "checkout.quote");
  assert.deepEqual(manifest.app, { entry: "checkout.quote", browser: "public/index.html", server: "server.mjs" });
  const other = await buildFile("examples/commerce", join(out, "deeper", "copy"), undefined, "checkout.quote");
  assert.deepEqual(manifest, other.manifest);
  assert.ok(manifest.artifacts.some(a => a.path === "public/index.html"));
  for (const artifact of manifest.artifacts) {
    const text = await readFile(join(out, artifact.path), "utf8");
    assert.equal(artifact.bytes, Buffer.byteLength(text));
    assert.equal(artifact.sha256, "sha256:" + createHash("sha256").update(text).digest("hex"));
    if (artifact.path.startsWith("public/")) {
      assert.ok(!text.includes(process.cwd()));
      assert.doesNotMatch(text, /node:|sourceMappingURL|__slopExamples/);
    }
  }
  const [defaults] = JSON.parse(initial);
  assert.deepEqual(defaults, { subtotal: 0, discount: 0, tax: 0, premium: false, remote: false, blocked: false });
  const order = { ...defaults, subtotal: { $int: "9007199254740993" }, discount: 1, tax: 5 };
  await check(JSON.stringify([order]), 200, { ok: true, value: { tag: "Ok", value: {
    net: { $int: "9007199254740992" }, delivery: { $int: "0" }, total: { $int: "9007199254740997" },
  } } });
  await check(JSON.stringify([{ ...order, blocked: true }]), 200, { ok: true, value: { tag: "Err", error: { tag: "Blocked" } } });
});

test("app: the static adapter and HTTP endpoint agree on results, rejections and bad arguments", async t => {
  const { check, url } = await app(t, "examples/fares.slop", "fare");
  await check("[15,0]", 200, { ok: true, value: { tag: "Ok", value: { $int: "125" } } });
  await check("[32,601]", 200, { ok: true, value: { tag: "Err", error: { tag: "InvalidSpend" } } });
  for (const input of ["[", "[15,1.00000000000000000001]", "[15,1e1]", "[15,9007199254740993]"]) {
    await check(input, 400, { ok: false, code: "INVALID_JSON_OR_INTEGER" });
  }
  await check("[false,0]", 400, { ok: false, code: "B_TYPE" });
  await check("[]", 400, { ok: false, code: "B_ARITY" });
  await check("{}", 400, { ok: false, code: "EXPECTED_ARGUMENT_ARRAY" });
  await check(" ".repeat(1024 * 1024 + 1), 413, { ok: false, code: "INPUT_TOO_LARGE" });
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await fetch(url, { method: "POST", body: "[]" })).status, 415);
  assert.equal((await fetch(new URL("/", url))).status, 404);
});

test("app: contract failures are not ordinary Result.Err values", async t => {
  const { check } = await app(t, "examples/arithmetic.slop", "arithmetic.double");
  await check("[0]", 422, { ok: false, code: "C_REQUIRES" });
  await check("[2]", 200, { ok: true, value: { $int: "4" } });
});

test("app: CLI requires an exported entry and never overwrites a deployment", async t => {
  const out = join(await workspace(t), "out");
  const run = (...args: string[]) => spawnSync(process.execPath, ["dist/src/cli.js", "build", "examples/alerts.slop", "--json", ...args], { encoding: "utf8" });
  assert.equal(run("--out-dir", out, "--app").status, 2);
  for (const invalid of ["Event", "wrong.update", "alerts.update.more"]) {
    assert.equal(run("--app", invalid, "--out-dir", out).status, 1);
  }
  const bad = await buildFile("examples/commerce", out, undefined, "quote");
  assert.equal(bad.diagnostics.at(-1)?.code, "E_NAME");
  const result = run("--out-dir", out, "--app", "update");
  assert.equal(result.status, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).manifest.app.entry, "alerts.update");
  const { initial } = await import(pathToFileURL(join(out, "public/entry.mjs")).href);
  assert.deepEqual(JSON.parse(initial), [{ threshold: 0, readings: [] }, { tag: "Batch", value: [] }]);
  assert.equal(run("--app", "view", "--out-dir", out).status, 2);
});
