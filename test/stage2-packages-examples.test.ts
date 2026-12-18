import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runExamples } from "../src/build.js";
import { DEFAULT_PROFILE, type BuildProfile } from "../src/profile.js";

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

test("slop test distinguishes pass, false, ContractFailure, and ResourceFailure with fresh per-example budgets, while check/build never run examples", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-test-outcomes-"));
  try {
    const srcFile = path.join(tmpDir, "outcomes.slop");
    await fs.writeFile(
      srcFile,
      "module outcomes\n" +
        "export positive\n\n" +
        "defn positive [x: Int] -> Int ! pure\n" +
        '  id "018f0000-0000-7000-8000-000000000101"\n' +
        "  requires (> x 0)\n" +
        "  body\n" +
        "    x\n\n" +
        "defn spin [n: Int] -> Bool ! pure\n" +
        "  body\n" +
        "    spin (+ n 1)\n\n" +
        'example "passing assertion"\n' +
        "  = (positive 5) 5\n\n" +
        'example "false assertion"\n' +
        "  = (positive 5) 6\n\n" +
        'example "contract failure assertion"\n' +
        "  = (positive 0) 0\n\n" +
        'example "resource failure assertion"\n' +
        "  spin 0\n\n" +
        'example "fresh budget after resource failure"\n' +
        "  = (positive 10) 10\n",
      "utf8",
    );

    // check MUST pass quickly without executing `spin 0`!
    const chk = await runCli(["check", srcFile, "--json"]);
    assert.equal(chk.code, 0, chk.stdout + chk.stderr);

    // build MUST pass quickly without executing `spin 0`, and manifest marks examples "not-run"
    const outDir = path.join(tmpDir, "out");
    const bld = await runCli(["build", srcFile, "--out-dir", outDir, "--json"]);
    assert.equal(bld.code, 0, bld.stdout + bld.stderr);
    const manifest = JSON.parse(await fs.readFile(path.join(outDir, "build-manifest.json"), "utf8"));
    assert.equal(manifest.evidence.examples, "not-run");

    // test via API with modest fuel/depth runs fast and reports all 5 distinct outcomes
    const tightProfile: BuildProfile = { ...DEFAULT_PROFILE, maxFuel: 200, maxCallDepth: 20 };
    const result = await runExamples(srcFile, tightProfile);
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
    assert.equal(result.results.length, 5);

    assert.equal(result.results[0]!.label, "passing assertion");
    assert.equal(result.results[0]!.outcome, "pass");

    assert.equal(result.results[1]!.label, "false assertion");
    assert.equal(result.results[1]!.outcome, "false");

    assert.equal(result.results[2]!.label, "contract failure assertion");
    assert.equal(result.results[2]!.outcome, "ContractFailure");
    assert.equal(result.results[2]!.failureCode, "C_REQUIRES");

    assert.equal(result.results[3]!.label, "resource failure assertion");
    assert.equal(result.results[3]!.outcome, "ResourceFailure");
    assert.ok(result.results[3]!.failureCode === "R_DEPTH" || result.results[3]!.failureCode === "R_FUEL");

    // Fresh budget means example #5 STILL passes after #4 exhausted resources!
    assert.equal(result.results[4]!.label, "fresh budget after resource failure");
    assert.equal(result.results[4]!.outcome, "pass");

    // CLI `slop test --json` on a passing file exits 0 with evidence.examples === "pass"
    const okFile = path.join(tmpDir, "all-pass.slop");
    await fs.writeFile(
      okFile,
      "module allpass\n" +
        "export inc\n\n" +
        "defn inc [n: Int] -> Int ! pure\n" +
        '  id "018f0000-0000-7000-8000-000000000102"\n' +
        "  body\n" +
        "    + n 1\n\n" +
        'example "inc works"\n' +
        "  = (inc 41) 42\n",
      "utf8",
    );
    const cliTest = await runCli(["test", okFile, "--json"]);
    assert.equal(cliTest.code, 0, cliTest.stdout + cliTest.stderr);
    const testJson = JSON.parse(cliTest.stdout);
    assert.equal(testJson.ok, true);
    assert.equal(testJson.passed, 1);
    assert.equal(testJson.failed, 0);
    assert.equal(testJson.results[0].outcome, "pass");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("multi-module slop.json package supports use imports, implicit field/with on unimported exported record, slop test, reproducible build, and cross-module .d.mts", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-pkg-"));
  try {
    const pkgDir = path.join(tmpDir, "pkg");
    await fs.mkdir(path.join(pkgDir, "src"), { recursive: true });

    await fs.writeFile(
      path.join(pkgDir, "slop.json"),
      JSON.stringify(
        {
          language: "0.5",
          modules: {
            money: "src/money.slop",
            ledger: "src/ledger.slop",
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );

    await fs.writeFile(
      path.join(pkgDir, "src/money.slop"),
      "module money\n" +
        "export Money Currency make-money add-money\n\n" +
        "enum Currency\n" +
        '  id "018f0000-0000-7000-8000-000000000201"\n' +
        "  GBP\n" +
        "  USD\n\n" +
        "record Money\n" +
        '  id "018f0000-0000-7000-8000-000000000202"\n' +
        "  currency: Currency\n" +
        "  pence: Int\n\n" +
        "defn make-money [currency: Currency, pence: Int] -> Money ! pure\n" +
        '  id "018f0000-0000-7000-8000-000000000203"\n' +
        "  body\n" +
        "    Money :currency currency :pence pence\n\n" +
        "defn add-money [a: Money, b: Money] -> Option<Money> ! pure\n" +
        '  id "018f0000-0000-7000-8000-000000000204"\n' +
        "  body\n" +
        "    if = (field a :currency) (field b :currency)\n" +
        "      Some (with a :pence (+ (field a :pence) (field b :pence)))\n" +
        "      None\n\n" +
        'example "add-money same currency"\n' +
        "  match add-money (Money :currency Currency.GBP :pence 10) (Money :currency Currency.GBP :pence 15)\n" +
        "    case Some m\n" +
        "      = (field m :pence) 25\n" +
        "    case None\n" +
        "      false\n",
      "utf8",
    );

    // Note: `ledger` imports `Currency` and `make-money` and `add-money`,
    // and intentionally does NOT import `Money` by name yet still uses `field` and `with` on values of type `Money` (spec §3)!
    await fs.writeFile(
      path.join(pkgDir, "src/ledger.slop"),
      "module ledger\n" +
        "use money [Currency make-money add-money]\n" +
        "export total-gbp\n\n" +
        "defn total-gbp [a: Int, b: Int] -> Int ! pure\n" +
        '  id "018f0000-0000-7000-8000-000000000205"\n' +
        "  body\n" +
        "    let m1 = make-money Currency.GBP a\n" +
        "      let m2 = with m1 :pence b\n" +
        "        match add-money m1 m2\n" +
        "          case Some sum\n" +
        "            field sum :pence\n" +
        "          case None\n" +
        "            0\n\n" +
        'example "ledger sums via imported money module"\n' +
        "  = (total-gbp 100 250) 350\n",
      "utf8",
    );

    // 1. slop check <pkgDir> --json
    const chk = await runCli(["check", pkgDir, "--json"]);
    assert.equal(chk.code, 0, chk.stdout + chk.stderr);
    const chkJson = JSON.parse(chk.stdout);
    assert.equal(chkJson.ok, true);
    assert.match(chkJson.revision, /^sha256:[0-9a-f]{64}$/);

    // 2. slop test <pkgDir> --json runs examples across BOTH modules
    const tst = await runCli(["test", pkgDir, "--json"]);
    assert.equal(tst.code, 0, tst.stdout + tst.stderr);
    const tstJson = JSON.parse(tst.stdout);
    assert.equal(tstJson.ok, true);
    assert.equal(tstJson.passed, 2);
    assert.equal(tstJson.failed, 0);

    // 3. Reproducible multi-module build
    const outA = path.join(tmpDir, "out-a");
    const outB = path.join(tmpDir, "out-b");
    const bldA = await runCli(["build", pkgDir, "--out-dir", outA, "--json"]);
    assert.equal(bldA.code, 0, bldA.stdout + bldA.stderr);
    const bldB = await runCli(["build", pkgDir, "--out-dir", outB, "--json"]);
    assert.equal(bldB.code, 0, bldB.stdout + bldB.stderr);

    const filesA = (await fs.readdir(outA)).sort();
    const filesB = (await fs.readdir(outB)).sort();
    assert.deepEqual(filesA, filesB);
    for (const f of filesA) {
      const bufA = await fs.readFile(path.join(outA, f));
      const bufB = await fs.readFile(path.join(outB, f));
      assert.ok(bufA.equals(bufB), `Mismatch in multi-module artifact ${f}`);
    }

    // 4. Generated public facades export ONLY `slop` (spec §9) and execute cleanly!
    const ledgerMod = await import(pathToFileURL(path.join(outA, "ledger.mjs")).href);
    assert.deepEqual(Object.keys(ledgerMod), ["slop"]);
    assert.equal(await ledgerMod.slop["total-gbp"](120n, 80n), 200n);

    const moneyMod = await import(pathToFileURL(path.join(outA, "money.mjs")).href);
    assert.deepEqual(Object.keys(moneyMod), ["slop"]);
    assert.deepEqual(
      await moneyMod.slop["add-money"](
        { currency: { tag: "GBP" }, pence: 50n },
        { currency: { tag: "GBP" }, pence: 75n },
      ),
      { tag: "Some", value: { currency: { tag: "GBP" }, pence: 125n } },
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("rejects import cycles, cross-module duplicate UUIDs/example labels, invalid slop.json keys/duplicates/escapes/symlinks, and Stage 3 adapters", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-pkg-err-"));
  try {
    // A. Import cycle
    const cycDir = path.join(tmpDir, "cycle");
    await fs.mkdir(cycDir, { recursive: true });
    await fs.writeFile(
      path.join(cycDir, "slop.json"),
      JSON.stringify({ language: "0.5", modules: { a: "a.slop", b: "b.slop" } }),
      "utf8",
    );
    await fs.writeFile(
      path.join(cycDir, "a.slop"),
      'module a\nuse b [fb]\nexport fa\ndefn fa [x: Int] -> Int ! pure\n  id "018f0000-0000-7000-8000-000000000301"\n  body\n    fb x\n',
      "utf8",
    );
    await fs.writeFile(
      path.join(cycDir, "b.slop"),
      'module b\nuse a [fa]\nexport fb\ndefn fb [x: Int] -> Int ! pure\n  id "018f0000-0000-7000-8000-000000000302"\n  body\n    fa x\n',
      "utf8",
    );
    const cycRes = await runCli(["check", cycDir, "--json"]);
    assert.equal(cycRes.code, 1);
    const cycJson = JSON.parse(cycRes.stdout);
    assert.ok(cycJson.diagnostics.some((d: any) => d.code === "E_NAME" && /cycle/i.test(d.message)));

    // B. Cross-module duplicate UUID & duplicate example label
    const dupDir = path.join(tmpDir, "dup");
    await fs.mkdir(dupDir, { recursive: true });
    await fs.writeFile(
      path.join(dupDir, "slop.json"),
      JSON.stringify({ language: "0.5", modules: { m1: "m1.slop", m2: "m2.slop" } }),
      "utf8",
    );
    await fs.writeFile(
      path.join(dupDir, "m1.slop"),
      'module m1\nexport f1\ndefn f1 [x: Int] -> Int ! pure\n  id "018f0000-0000-7000-8000-000000000399"\n  body\n    x\nexample "same label"\n  true\n',
      "utf8",
    );
    await fs.writeFile(
      path.join(dupDir, "m2.slop"),
      'module m2\nexport f2\ndefn f2 [x: Int] -> Int ! pure\n  id "018f0000-0000-7000-8000-000000000399"\n  body\n    x\nexample "same label"\n  true\n',
      "utf8",
    );
    const dupRes = await runCli(["check", dupDir, "--json"]);
    assert.equal(dupRes.code, 1);
    const dupJson = JSON.parse(dupRes.stdout);
    assert.ok(dupJson.diagnostics.some((d: any) => d.code === "E_DUPLICATE_ID"));
    assert.ok(dupJson.diagnostics.some((d: any) => d.code === "E_NAME" && /example/i.test(d.message)));

    // C. Duplicate JSON key in slop.json
    const dupKeyDir = path.join(tmpDir, "dupkey");
    await fs.mkdir(dupKeyDir, { recursive: true });
    await fs.writeFile(
      path.join(dupKeyDir, "slop.json"),
      '{"language":"0.5","modules":{"a":"a.slop","a":"b.slop"}}',
      "utf8",
    );
    const dupKeyRes = await runCli(["check", dupKeyDir, "--json"]);
    assert.equal(dupKeyRes.code, 1);
    assert.ok(JSON.parse(dupKeyRes.stdout).diagnostics.some((d: any) => d.code === "E_SYNTAX"));

    // D. Path escape (`../evil.slop`)
    const escDir = path.join(tmpDir, "esc");
    await fs.mkdir(escDir, { recursive: true });
    await fs.writeFile(
      path.join(escDir, "slop.json"),
      JSON.stringify({ language: "0.5", modules: { a: "../evil.slop" } }),
      "utf8",
    );
    const escRes = await runCli(["check", escDir, "--json"]);
    assert.equal(escRes.code, 1);
    assert.ok(JSON.parse(escRes.stdout).diagnostics.some((d: any) => d.code === "E_SYNTAX"));

    // E. Symlinked .slop input rejected
    const symDir = path.join(tmpDir, "sym");
    await fs.mkdir(symDir, { recursive: true });
    const targetFile = path.join(tmpDir, "real.slop");
    await fs.writeFile(targetFile, "module a\n", "utf8");
    await fs.symlink(targetFile, path.join(symDir, "a.slop"));
    await fs.writeFile(
      path.join(symDir, "slop.json"),
      JSON.stringify({ language: "0.5", modules: { a: "a.slop" } }),
      "utf8",
    );
    const symRes = await runCli(["check", symDir, "--json"]);
    assert.equal(symRes.code, 1);
    assert.ok(JSON.parse(symRes.stdout).diagnostics.some((d: any) => d.code === "E_IO" || d.code === "E_SYNTAX"));

    // F. Stage 3 adapters key -> E_UNSUPPORTED
    const adpDir = path.join(tmpDir, "adp");
    await fs.mkdir(adpDir, { recursive: true });
    await fs.writeFile(path.join(adpDir, "a.slop"), "module a\n", "utf8");
    await fs.writeFile(
      path.join(adpDir, "slop.json"),
      JSON.stringify({
        language: "0.5",
        modules: { a: "a.slop" },
        adapters: { "a.slugs": { implementation: "slugs.mjs", profile: "trusted-node" } },
      }),
      "utf8",
    );
    const adpRes = await runCli(["check", adpDir, "--json"]);
    assert.equal(adpRes.code, 1);
    assert.ok(JSON.parse(adpRes.stdout).diagnostics.some((d: any) => d.code === "E_UNSUPPORTED"));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("opt-in fuel trace accounts for hot locations, failed charges and fresh budgets", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-fuel-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "growth.slop");
  await fs.writeFile(file, `module growth

defn keep [xs: Vec<Int>, x: Int] -> Vec<Int> ! pure
  body
    vec-push xs x

defn positive [x: Int] -> Bool ! pure
  body
    > x 0

defn all [xs: Vec<Int>] -> Vec<Int> ! pure
  body
    filter xs positive

example "copying"
  let xs = [${Array(650).fill(1).join(",")}]
    = (fold keep [] xs) xs

example "linear"
  let xs = [${Array(650).fill(1).join(",")}]
    = (all xs) xs

example "text"
  = (string-join ["🥑", "", "🍅"] "!") "🥑!!🍅"
`);
  const profile = { ...DEFAULT_PROFILE, maxFuel: 10000 };
  const traced = await runExamples(file, profile, true);
  const ordinary = await runExamples(file, profile);
  assert.deepEqual(traced.results.map(({ fuel, ...result }) => result), ordinary.results);
  assert.equal(traced.results[0]!.failureCode, "R_FUEL");
  const failed = traced.results[0]!.fuel!;
  assert.equal(failed.limit, 10000);
  assert.ok(failed.used <= failed.limit && failed.used + failed.denied!.ticks > failed.limit);
  assert.equal(failed.hotspots[0]!.line, 5);
  assert.ok(failed.vectorCopies > 0);
  assert.equal(failed.hotspots[0]!.vectorCopies, failed.vectorCopies);
  assert.equal(failed.hotspots[0]!.stack[0]!.line, 3);
  assert.equal(traced.results[1]!.outcome, "pass");
  assert.equal(traced.results[1]!.fuel!.maxVectorLength, 650);
  assert.equal(traced.results[1]!.fuel!.vectorCopies, 0);
  assert.equal(traced.results[2]!.fuel!.maxStringScalars, 4);
  const cli = await runCli(["test", "examples/commerce", "--fuel", "--json"]);
  assert.equal(cli.code, 0);
  const results = JSON.parse(cli.stdout).results;
  assert.ok(results.every((r: any) => r.module && r.fuel.used > 0 && r.fuel.hotspots.length <= 3));
  assert.match((await runCli(["test", file, "--fuel"])).stdout, /growth.slop:5:5/);
});

test("fuel counts existing slots copied by successful appends and joins only", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-copies-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "copies.slop");
  await fs.writeFile(file, `module copies
example "both operations"
  let xs = vec-push [1, 2] 3
    = (vec-concat xs [4]) [1, 2, 3, 4]

example "nested vectors count slots not payloads"
  = (length (vec-push [[1, 2, 3]] [4])) 2
`);
  const normal = await runExamples(file, DEFAULT_PROFILE, true);
  assert.ok(normal.ok);
  const both = normal.results[0]!.fuel!;
  assert.equal(both.vectorCopies, 2 + 4);
  // Only the join makes the top three; the total still includes the push.
  assert.equal(both.hotspots.find(h => h.line === 4 && h.column === 7)?.vectorCopies, 4);
  assert.equal(normal.results[1]!.fuel!.vectorCopies, 1);
  const limited = await runExamples(file, { ...DEFAULT_PROFILE, maxVectorLength: 3 }, true);
  assert.equal(limited.results[0]!.failureCode, "R_SIZE");
  const partial = limited.results[0]!.fuel!;
  assert.equal(partial.vectorCopies, 2);
  assert.equal(partial.hotspots.find(h => h.line === 3 && h.column === 12)?.vectorCopies, 2);
  const denied = await runExamples(file, { ...DEFAULT_PROFILE, maxFuel: partial.used }, true);
  assert.equal(denied.results[0]!.failureCode, "R_FUEL");
  assert.equal(denied.results[0]!.fuel!.denied?.ticks, 5);
  assert.equal(denied.results[0]!.fuel!.vectorCopies, 2);
  const json = await runCli(["test", file, "--fuel", "--json"]);
  assert.equal(JSON.parse(json.stdout).results[0].fuel.vectorCopies, 6);
  assert.match((await runCli(["test", file, "--fuel"])).stdout, /6 vector slots copied/);
});

test("flatten charges for empty batches and counts only completed copies", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-batches-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "batches.slop");
  await fs.writeFile(file, `module batches
example "three chunks"
  let xs = vec-slice [[1, 2], [], [3, 4]] 0 3
    = (length (vec-flatten xs)) 4
`);
  const normal = await runExamples(file, DEFAULT_PROFILE, true);
  assert.ok(normal.ok);
  const fuel = normal.results[0]!.fuel!;
  assert.equal(fuel.vectorCopies, 3 + 4);
  const join = fuel.hotspots.find(h => h.line === 4 && h.vectorCopies === 4)!;
  assert.equal(join.ticks, 3 + 1 + 4);
  const small = await runExamples(file, { ...DEFAULT_PROFILE, maxVectorLength: 3 }, true);
  const failed = small.results[0]!;
  assert.equal(failed.failureCode, "R_SIZE");
  assert.equal(failed.fuel!.vectorCopies, 3);
  const tight = await runExamples(file, { ...DEFAULT_PROFILE, maxFuel: failed.fuel!.used }, true);
  assert.equal(tight.results[0]!.failureCode, "R_FUEL");
  assert.equal(tight.results[0]!.fuel!.denied?.ticks, 5);
  assert.equal(tight.results[0]!.fuel!.vectorCopies, 3);
});
