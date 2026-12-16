import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSource } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { generateModule } from "../src/codegen.js";
import { generateRuntimeMjs, generateRuntimeDts } from "../src/runtime-template.js";
import { DEFAULT_PROFILE, type BuildProfile } from "../src/profile.js";

async function emitAndImport(
  src: string,
  profile: BuildProfile = DEFAULT_PROFILE,
  fileName = "arithmetic.graft",
) {
  const parsed = parseSource(fileName, Buffer.from(src, "utf8"), profile);
  assert.equal(parsed.diagnostics.length, 0, JSON.stringify(parsed.diagnostics));
  const checked = checkModule(parsed.cst!, profile);
  const errors = checked.diagnostics.filter((d) => d.severity === "error");
  assert.equal(errors.length, 0, JSON.stringify(errors));

  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "graft-codegen-"));
  const mod = generateModule(checked.ir!, parsed.lineIndex!, profile, fileName);
  await fs.writeFile(path.join(outDir, "graft-runtime.mjs"), generateRuntimeMjs(), "utf8");
  await fs.writeFile(path.join(outDir, "graft-runtime.d.mts"), generateRuntimeDts(), "utf8");
  const modPath = path.join(outDir, `${checked.ir!.moduleName}.mjs`);
  await fs.writeFile(modPath, mod.mjs, "utf8");
  await fs.writeFile(`${modPath}.map`, mod.map, "utf8");
  await fs.writeFile(path.join(outDir, `${checked.ir!.moduleName}.d.mts`), mod.dts, "utf8");
  await fs.writeFile(path.join(outDir, fileName), src, "utf8");

  const imported = await import(pathToFileURL(modPath).href);
  return { imported, outDir, modPath, mod };
}

test("HANDOVER Check #1: arithmetic fixture round-trips BigInt, rejects number/arity, enforces requires & ensures", async () => {
  const src =
    "module arithmetic\n" +
    "export double\n\n" +
    "defn double [value: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000001"\n' +
    "  requires (> value 0)\n" +
    "  ensures (= result (* value 2))\n" +
    "  body\n" +
    "    * value 2\n";
  const { imported, outDir } = await emitAndImport(src);
  try {
    const value = 9007199254740993n;
    assert.equal(await imported.graft.double(value), 18014398509481986n);

    // JS number rejected asynchronously (never synchronous throw)
    let pNum: Promise<unknown>;
    assert.doesNotThrow(() => {
      pNum = imported.graft.double(42);
    });
    await assert.rejects(pNum!, (err: any) => {
      assert.equal(err.category, "BoundaryFailure");
      assert.equal(err.code, "B_TYPE");
      assert.ok(!String(err.message).includes("42"), "Must not leak input value");
      return true;
    });

    // Wrong arity rejected asynchronously
    let pArity: Promise<unknown>;
    assert.doesNotThrow(() => {
      pArity = imported.graft.double(1n, 2n);
    });
    await assert.rejects(pArity!, (err: any) => {
      assert.equal(err.category, "BoundaryFailure");
      assert.equal(err.code, "B_ARITY");
      return true;
    });

    // Precondition violation on 0n
    await assert.rejects(imported.graft.double(0n), (err: any) => {
      assert.equal(err.category, "ContractFailure");
      assert.equal(err.code, "C_REQUIRES");
      assert.equal(err.declarationId, "018f0000-0000-7000-8000-000000000001");
      return true;
    });
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }

  // Buggy body (+ value 2) fails postcondition for 3n
  const buggySrc = src.replace("* value 2\n", "+ value 2\n");
  const buggy = await emitAndImport(buggySrc);
  try {
    await assert.rejects(buggy.imported.graft.double(3n), (err: any) => {
      assert.equal(err.category, "ContractFailure");
      assert.equal(err.code, "C_ENSURES");
      assert.ok(!String(err.message).includes("3"), "Must not leak input value");
      return true;
    });
  } finally {
    await fs.rm(buggy.outDir, { recursive: true, force: true });
  }
});

test("HANDOVER Check #5: short-circuiting, branch laziness, internal contracts, let forms, strings & recursion", async () => {
  const src =
    "module logic\n" +
    "export safe-call str-demo abs-fact\n\n" +
    "defn fail-pre [x: Int] -> Bool ! pure\n" +
    "  requires (> x 0)\n" +
    "  body\n" +
    "    true\n\n" +
    "defn safe-call [flag: Bool, x: Int] -> Bool ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000010"\n' +
    "  ensures (= result result)\n" +
    "  body\n" +
    "    and flag (fail-pre x)\n\n" +
    "defn str-demo [a: String, b: String] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000011"\n' +
    "  body\n" +
    "    let joined = string-append a b\n" +
    "      string-length joined\n\n" +
    "defn abs-fact [n: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000012"\n' +
    "  body\n" +
    "    let mag =\n" +
    "      if < n 0\n" +
    "        - n\n" +
    "        n\n" +
    "      if = mag 0\n" +
    "        1\n" +
    "        * mag (abs-fact (- mag 1))\n";

  const { imported, outDir } = await emitAndImport(src);
  try {
    // Short-circuit: flag=false prevents calling fail-pre(-1)
    assert.equal(await imported.graft["safe-call"](false, -1n), false);
    // Internal call contract enforced when flag=true, and caller's postcondition skipped
    await assert.rejects(imported.graft["safe-call"](true, -1n), (err: any) => {
      assert.equal(err.category, "ContractFailure");
      assert.equal(err.code, "C_REQUIRES");
      return true;
    });

    // Unicode scalar count: emoji is 1 scalar, not 2 UTF-16 code units
    assert.equal(await imported.graft["str-demo"]("hi", "\u{1F600}"), 3n);
    // Unpaired surrogate from JS host rejected as BoundaryFailure
    await assert.rejects(imported.graft["str-demo"]("\ud83d", "a"), (err: any) => {
      assert.equal(err.category, "BoundaryFailure");
      assert.equal(err.code, "B_TYPE");
      return true;
    });

    // Block let + recursion
    assert.equal(await imported.graft["abs-fact"](-5n), 120n);
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
});

test("HANDOVER Check #5: tiny shared budgets stop recursion, helper chains, and oversized primitive work", async () => {
  const src =
    "module budgets\n" +
    "export spin chain big-mul big-str\n\n" +
    "defn spin [n: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000020"\n' +
    "  body\n" +
    "    if <= n 0\n" +
    "      0\n" +
    "      spin (- n 1)\n\n" +
    "defn step [n: Int] -> Int ! pure\n" +
    "  body\n" +
    "    + n 1\n\n" +
    "defn chain [n: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000021"\n' +
    "  body\n" +
    "    step (step (step (step n)))\n\n" +
    "defn big-mul [a: Int, b: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000022"\n' +
    "  body\n" +
    "    * a b\n\n" +
    "defn big-str [a: String, b: String] -> String ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000023"\n' +
    "  body\n" +
    "    string-append a b\n";

  const tinyFuel: BuildProfile = {
    ...DEFAULT_PROFILE,
    maxFuel: 20,
    maxCallDepth: 5,
    maxIntBits: 16,
    maxStringScalars: 5,
  };
  const { imported, outDir } = await emitAndImport(src, tinyFuel);
  try {
    // Recursion hits R_DEPTH or R_FUEL
    await assert.rejects(imported.graft.spin(100n), (err: any) => {
      assert.equal(err.category, "ResourceFailure");
      assert.ok(err.code === "R_DEPTH" || err.code === "R_FUEL");
      return true;
    });

    // Helper chain shares budget without resetting
    await assert.rejects(imported.graft.chain(1n), (err: any) => {
      assert.equal(err.category, "ResourceFailure");
      assert.equal(err.code, "R_FUEL");
      return true;
    });

    // Host BigInt >= (1n << 16n) rejected by O(1) preflight as R_SIZE
    await assert.rejects(imported.graft["big-mul"](1n << 16n, 1n), (err: any) => {
      assert.equal(err.category, "ResourceFailure");
      assert.equal(err.code, "R_SIZE");
      return true;
    });

    // Multiplication growth beyond 16 bits preflighted as R_SIZE
    await assert.rejects(imported.graft["big-mul"](1000n, 1000n), (err: any) => {
      assert.equal(err.category, "ResourceFailure");
      assert.equal(err.code, "R_SIZE");
      return true;
    });

    // String append beyond 5 scalars preflighted as R_SIZE
    await assert.rejects(imported.graft["big-str"]("abc", "def"), (err: any) => {
      assert.equal(err.category, "ResourceFailure");
      assert.equal(err.code, "R_SIZE");
      return true;
    });
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
});
