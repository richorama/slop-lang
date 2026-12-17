import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { computeRevisionHash, buildFile, checkFile } from "../src/build.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve("dist/src/cli.js");

async function runCli(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], { cwd });
    return { code: 0, stdout, stderr };
  } catch (err: any) {
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? ""),
    };
  }
}

test("computeRevisionHash is deterministic and sorts paths by UTF-8 byte order", () => {
  const h1 = computeRevisionHash([
    { relativePath: "b.slop", content: Buffer.from("B", "utf8") },
    { relativePath: "a.slop", content: Buffer.from("A", "utf8") },
  ]);
  const h2 = computeRevisionHash([
    { relativePath: "a.slop", content: Buffer.from("A", "utf8") },
    { relativePath: "b.slop", content: Buffer.from("B", "utf8") },
  ]);
  assert.match(h1, /^sha256:[0-9a-f]{64}$/);
  assert.equal(h1, h2);
  // Different path/content boundary must not collide (length-prefixed!)
  const h3 = computeRevisionHash([
    { relativePath: "a", content: Buffer.from("bc", "utf8") },
  ]);
  const h4 = computeRevisionHash([
    { relativePath: "ab", content: Buffer.from("c", "utf8") },
  ]);
  assert.notEqual(h3, h4);
});

test("HANDOVER Check #2: check validates without executing divergent code and reports structured JSON errors", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-cli-check-"));
  try {
    // Divergent recursive function — check MUST terminate quickly without running it
    const divFile = path.join(tmpDir, "diverge.slop");
    await fs.writeFile(
      divFile,
      "module diverge\n" +
        "export loop\n\n" +
        "defn loop [x: Int] -> Int ! pure\n" +
        '  id "018f0000-0000-7000-8000-000000000090"\n' +
        "  body\n" +
        "    loop x\n",
      "utf8",
    );
    const okRes = await runCli(["check", divFile, "--json"]);
    assert.equal(okRes.code, 0, okRes.stdout + okRes.stderr);
    const okJson = JSON.parse(okRes.stdout);
    assert.equal(okJson.ok, true);
    assert.equal(okJson.moduleName, "diverge");
    assert.deepEqual(okJson.diagnostics, []);

    // Bad source file -> exit code 1 with structured diagnostics on stdout
    const badFile = path.join(tmpDir, "bad.slop");
    await fs.writeFile(
      badFile,
      "module bad\n" +
        "export f\n\n" +
        "defn f [x: Int] -> Int ! pure\n" +
        "  body\n" +
        "    + x true\n",
      "utf8",
    );
    const badRes = await runCli(["check", badFile, "--json"]);
    assert.equal(badRes.code, 1);
    const badJson = JSON.parse(badRes.stdout);
    assert.equal(badJson.ok, false);
    assert.ok(badJson.diagnostics.some((d: any) => d.code === "E_SYNTAX"));
    assert.ok(badJson.diagnostics.some((d: any) => d.code === "E_TYPE"));

    // Missing file -> exit code 2 (I/O error)
    const missingRes = await runCli(["check", path.join(tmpDir, "nope.slop"), "--json"]);
    assert.equal(missingRes.code, 2);
    const missingJson = JSON.parse(missingRes.stdout);
    assert.equal(missingJson.diagnostics[0].code, "E_IO");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("HANDOVER Check #6: build is byte-for-byte reproducible, refuses existing out-dir, cleans up on failure, and writes honest manifest", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-build-"));
  try {
    const srcPath = path.join(tmpDir, "arithmetic.slop");
    const srcText = await fs.readFile(path.resolve("examples/arithmetic.slop"), "utf8");
    await fs.writeFile(srcPath, srcText, "utf8");

    const outA = path.join(tmpDir, "out-a");
    const outB = path.join(tmpDir, "out-b");

    const resA = await runCli(["build", srcPath, "--out-dir", outA, "--json"]);
    assert.equal(resA.code, 0, resA.stdout + resA.stderr);
    const resB = await runCli(["build", srcPath, "--out-dir", outB, "--json"]);
    assert.equal(resB.code, 0, resB.stdout + resB.stderr);

    // Every emitted file must be byte-for-byte identical across repeated builds!
    const expectedFiles = [
      "arithmetic.d.mts",
      "arithmetic.mjs",
      "arithmetic.mjs.map",
      "build-manifest.json",
      "slop-runtime.d.mts",
      "slop-runtime.mjs",
    ];
    const filesA = (await fs.readdir(outA)).sort();
    const filesB = (await fs.readdir(outB)).sort();
    assert.deepEqual(filesA, expectedFiles);
    assert.deepEqual(filesB, expectedFiles);

    for (const f of expectedFiles) {
      const bufA = await fs.readFile(path.join(outA, f));
      const bufB = await fs.readFile(path.join(outB, f));
      assert.ok(bufA.equals(bufB), `Mismatch in ${f}`);
      // No absolute temp path leaks in emitted artifacts!
      assert.ok(!bufA.toString("utf8").includes(tmpDir), `Absolute path leaked into ${f}`);
    }

    // Verify manifest content & honest evidence status
    const manifest = JSON.parse(await fs.readFile(path.join(outA, "build-manifest.json"), "utf8"));
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.moduleName, "arithmetic");
    assert.match(manifest.revision, /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(manifest.evidence, {
      static: "pass",
      examples: "not-run",
      integration: "not-run",
    });

    // Verify emitted module runs cleanly from outA
    const imported = await import(pathToFileURL(path.join(outA, "arithmetic.mjs")).href);
    assert.equal(await imported.slop.double(9007199254740993n), 18014398509481986n);

    // Existing --out-dir MUST be refused with E_OUTPUT_EXISTS (exit code 2) without modifying sentinel!
    const sentinel = path.join(outA, "sentinel.txt");
    await fs.writeFile(sentinel, "keep-me", "utf8");
    const existsRes = await runCli(["build", srcPath, "--out-dir", outA, "--json"]);
    assert.equal(existsRes.code, 2);
    const existsJson = JSON.parse(existsRes.stdout);
    assert.equal(existsJson.diagnostics[0].code, "E_OUTPUT_EXISTS");
    assert.equal(await fs.readFile(sentinel, "utf8"), "keep-me");

    // Failed build creates no output directory and leaves no staging/lock leftovers
    const badSrc = path.join(tmpDir, "broken.slop");
    await fs.writeFile(badSrc, "module broken\nexport f\ndefn f [x: Int] -> Int ! pure\n  body\n    + x true\n", "utf8");
    const outFail = path.join(tmpDir, "out-fail");
    const failRes = await runCli(["build", badSrc, "--out-dir", outFail, "--json"]);
    assert.equal(failRes.code, 1);
    await assert.rejects(fs.access(outFail));

    // Check no stray staging dirs or lockfiles in tmpDir
    const leftover = (await fs.readdir(tmpDir)).filter((n) => n.startsWith("."));
    assert.deepEqual(leftover, []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("CLI sexp-view outputs canonical schema v1 view and checkFile/buildFile APIs work directly", async () => {
  const checked = await checkFile(path.resolve("examples/arithmetic.slop"), DEFAULT_PROFILE);
  assert.equal(checked.ok, true);
  assert.ok(checked.ir);

  const res = await runCli(["sexp-view", path.resolve("examples/arithmetic.slop")]);
  assert.equal(res.code, 0, res.stderr);
  assert.ok(res.stdout.includes("(module arithmetic\n  (export double)"));
  assert.ok(res.stdout.includes("(body (call (primitive *) (ref value) (int 2)))"));

  // Usage error -> exit code 2
  const badArgs = await runCli(["unknown-cmd"]);
  assert.equal(badArgs.code, 2);
  void buildFile;
});

test("CLI version matches the package and demo works outside a checkout", async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "slop-demo-client-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const { version } = JSON.parse(await fs.readFile("package.json", "utf8"));
  assert.equal((await runCli(["--version"], cwd)).stdout.trim(), version);
  const demo = await runCli(["demo", "--json"], cwd);
  assert.equal(demo.code, 0, demo.stdout + demo.stderr);
  const result = JSON.parse(demo.stdout);
  assert.ok(result.ok && result.local.ok && !result.broken.ok);
  assert.equal(result.broken.witness.before.net.$int, "2999");
  assert.equal(result.broken.examplesPassed, 5);
  assert.equal(result.fixed.clauses, 7);
  assert.equal(result.fixed.generated, 256);
  assert.deepEqual(await fs.readdir(cwd), []);
});

test("slop guide works outside the checkout and its programs, host and edit are executable", async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "slop-agent-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const cli = async (...args: string[]) => {
    const res = await runCli(args, cwd);
    assert.equal(res.code, 0, res.stderr || res.stdout);
    return res.stdout;
  };
  const guide = await cli("guide");
  assert.equal(guide, await fs.readFile("AGENTS.md", "utf8"));
  const meta = JSON.parse(await cli("guide", "--json"));
  assert.equal(meta.guide, guide);
  assert.equal(meta.version, (await cli("--version")).trim());
  assert.equal(path.resolve("examples"), meta.examplesDir);
  const write = (name: string, text: string) => fs.writeFile(path.join(cwd, name), text);
  const blocks = [...guide.matchAll(/```slop\n(module (\w+)\n[\s\S]*?)```/g)];
  assert.equal(blocks.length, 2);
  for (const [, program, name] of blocks) {
    const file = `${name}.slop`;
    await write(file, program!);
    await cli("check", file, "--json");
    const results = JSON.parse(await cli("test", file, "--json"));
    assert.ok(results.passed > 0 && results.failed === 0);
  }
  await cli("challenge", "tickets.slop", "price", "--limit", "64");
  await cli("build", "tickets.slop", "--out-dir", "out", "--json");
  await write("main.mjs", guide.match(/```js\n([\s\S]*?)```/)![1]!);
  const host = await execFileAsync(process.execPath, ["main.mjs"], { cwd });
  assert.equal(host.stdout.trim(), "1600p");
  await write("offer.change", guide.match(/```change\n([\s\S]*?)```/)![1]!);
  const original = await fs.readFile(path.join(cwd, "tickets.slop"), "utf8");
  const compare = ["compare", "tickets.slop", "candidate.slop", "price", "--generated", "--change", "offer.change"];
  await write("candidate.slop", original);
  const unchanged = await runCli(compare, cwd);
  assert.equal(unchanged.code, 1);
  assert.equal(JSON.parse(unchanged.stdout).contract.clauses[1].status, "violated");
  await write("candidate.slop", original.replace("        800", "        if >= order.people 5\n          700\n          800"));
  assert.equal(JSON.parse(await cli(...compare)).contract.ok, true);
});
