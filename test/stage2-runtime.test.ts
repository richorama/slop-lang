import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSource } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { generateModule } from "../src/codegen.js";
import { generateRuntimeMjs, generateRuntimeDts } from "../src/runtime-template.js";
import { DEFAULT_PROFILE, type BuildProfile } from "../src/profile.js";

const execFileAsync = promisify(execFile);

async function compileAndLoad(
  src: string,
  profile: BuildProfile = DEFAULT_PROFILE,
): Promise<{
  slop: Record<string, any>;
  outDir: string;
  cleanup: () => Promise<void>;
}> {
  const parsed = parseSource("test.slop", Buffer.from(src, "utf8"), profile);
  assert.deepEqual(
    parsed.diagnostics.filter((d) => d.severity === "error"),
    [],
    `Parse failed: ${JSON.stringify(parsed.diagnostics)}`,
  );
  const checked = checkModule(parsed.cst!, profile);
  assert.deepEqual(
    checked.diagnostics.filter((d) => d.severity === "error"),
    [],
    `Check failed: ${JSON.stringify(checked.diagnostics)}`,
  );

  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "slop-s2-rt-"));
  const mod = generateModule(checked.ir!, parsed.lineIndex!, profile, "test.slop");
  await fs.writeFile(path.join(outDir, "slop-runtime.mjs"), generateRuntimeMjs(), "utf8");
  await fs.writeFile(path.join(outDir, "slop-runtime.d.mts"), generateRuntimeDts(), "utf8");
  await fs.writeFile(path.join(outDir, `${checked.ir!.moduleName}.mjs`), mod.mjs, "utf8");
  await fs.writeFile(path.join(outDir, `${checked.ir!.moduleName}.mjs.map`), mod.map, "utf8");
  await fs.writeFile(path.join(outDir, `${checked.ir!.moduleName}.d.mts`), mod.dts, "utf8");

  const imported = await import(pathToFileURL(path.join(outDir, `${checked.ir!.moduleName}.mjs`)).href);
  return {
    slop: imported.slop,
    outDir,
    cleanup: () => fs.rm(outDir, { recursive: true, force: true }),
  };
}

const BANKING_SOURCE = `module banking
export Account TransferReceipt TransferError transfer

record Account
  id "018f0000-0000-7000-8000-000000000010"
  id: String
  pence: Int

record TransferReceipt
  id "018f0000-0000-7000-8000-000000000011"
  from: Account
  to: Account
  amount: Int

enum TransferError
  id "018f0000-0000-7000-8000-000000000012"
  SameAccount
  InsufficientFunds Int

defn transfer [from: Account, to: Account, amount: Int] -> Result<TransferReceipt, TransferError> ! pure
  id "018f0000-0000-7000-8000-000000000013"
  requires (> amount 0)
  requires (>= (field from :pence) 0)
  requires (>= (field to :pence) 0)
  ensures
    match result
      case Ok receipt
        and
          = (+ (field (field receipt :from) :pence) (field (field receipt :to) :pence)) (+ (field from :pence) (field to :pence))
          = (field receipt :amount) amount
      case Err _
        true
  body
    cond
      case = (field from :id) (field to :id)
        Err TransferError.SameAccount
      case < (field from :pence) amount
        Err (TransferError.InsufficientFunds (- amount (field from :pence)))
      else
        let updated-from = with from :pence (- (field from :pence) amount)
          let updated-to = with to :pence (+ (field to :pence) amount)
            Ok
              TransferReceipt
                :from updated-from
                :to updated-to
                :amount amount
`;

test("executes full banking module from JS host with Ok/Err, records, enums, cond, match, field, with, and contracts", async () => {
  const { slop, cleanup } = await compileAndLoad(BANKING_SOURCE);
  try {
    const a = { id: "A", pence: 1000n };
    const b = { id: "B", pence: 250n };
    const okRes = await slop.transfer(a, b, 300n);
    assert.deepEqual(okRes, {
      tag: "Ok",
      value: {
        from: { id: "A", pence: 700n },
        to: { id: "B", pence: 550n },
        amount: 300n,
      },
    });
    // Caller objects untouched; returned objects detached
    assert.equal(a.pence, 1000n);
    assert.equal(b.pence, 250n);

    const sameErr = await slop.transfer({ id: "A", pence: 100n }, { id: "A", pence: 100n }, 50n);
    assert.deepEqual(sameErr, {
      tag: "Err",
      error: { tag: "SameAccount" },
    });

    const lowErr = await slop.transfer({ id: "A", pence: 20n }, { id: "B", pence: 0n }, 50n);
    assert.deepEqual(lowErr, {
      tag: "Err",
      error: { tag: "InsufficientFunds", value: 30n },
    });

    // Contract precondition failure
    await assert.rejects(
      () => slop.transfer({ id: "A", pence: 100n }, { id: "B", pence: 100n }, 0n),
      (err: any) =>
        err.category === "ContractFailure" &&
        err.code === "C_REQUIRES" &&
        err.declarationId === "018f0000-0000-7000-8000-000000000013",
    );
  } finally {
    await cleanup();
  }
});

test("enforces strict host boundary validation: getters never invoked, symbols/holes/extra/cycles rejected, shared acyclic refs counted, safe constructor field", async () => {
  const src =
    "module boundary\n" +
    "export Box SafeRec echo-box echo-vec echo-safe echo-unit\n\n" +
    "record Box\n" +
    '  id "018f0000-0000-7000-8000-000000000020"\n' +
    "  label: String\n" +
    "  count: Int\n\n" +
    "record SafeRec\n" +
    '  id "018f0000-0000-7000-8000-000000000021"\n' +
    "  constructor: String\n" +
    "  item-id: Int\n\n" +
    "defn echo-box [b: Box] -> Box ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000022"\n' +
    "  body\n" +
    "    b\n\n" +
    "defn echo-vec [xs: Vec<Box>] -> Vec<Box> ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000023"\n' +
    "  body\n" +
    "    xs\n\n" +
    "defn echo-safe [r: SafeRec] -> SafeRec ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000024"\n' +
    "  body\n" +
    "    with r :item-id (+ (field r :item-id) 1)\n\n" +
    "defn echo-unit [u: Unit] -> Unit ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000025"\n' +
    "  body\n" +
    "    if (= u unit)\n" +
    "      unit\n" +
    "      u\n";

  const tightProfile: BuildProfile = {
    ...DEFAULT_PROFILE,
    maxTraversalNodes: 15,
    maxTraversalDepth: 4,
    maxVectorLength: 10,
  };
  const { slop, cleanup } = await compileAndLoad(src, tightProfile);
  try {
    // 1. Getter MUST NOT be invoked, rejected as BoundaryFailure
    let getterCalled = false;
    const withGetter = {
      get label() {
        getterCalled = true;
        return "boom";
      },
      count: 1n,
    };
    await assert.rejects(
      () => slop["echo-box"](withGetter),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
    assert.equal(getterCalled, false, "Getter must never be invoked during validation");

    // 2. Extra property, missing property, symbol key, non-enumerable prop, class instance
    await assert.rejects(
      () => slop["echo-box"]({ label: "a", count: 1n, extra: true }),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
    await assert.rejects(
      () => slop["echo-box"]({ label: "a" }),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
    const withSym: any = { label: "a", count: 1n, [Symbol("x")]: 1 };
    await assert.rejects(
      () => slop["echo-box"](withSym),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
    const nonEnum: any = { label: "a" };
    Object.defineProperty(nonEnum, "count", { value: 1n, enumerable: false });
    await assert.rejects(
      () => slop["echo-box"](nonEnum),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
    class CustomBox {
      label = "a";
      count = 1n;
    }
    await assert.rejects(
      () => slop["echo-box"](new CustomBox()),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );

    // 3. Null-prototype object IS accepted!
    const nullProto = Object.assign(Object.create(null), { label: "ok", count: 5n });
    assert.deepEqual(await slop["echo-box"](nullProto), { label: "ok", count: 5n });

    // 4. Sparse array hole and extra property on array MUST be rejected
    const sparse: any[] = [];
    sparse.length = 1;
    await assert.rejects(
      () => slop["echo-vec"](sparse),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
    const extraArr: any = [{ label: "a", count: 1n }];
    extraArr.tag = "bad";
    await assert.rejects(
      () => slop["echo-vec"](extraArr),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );

    // 5. Shared acyclic object references ARE allowed when within node budget,
    //    AND every occurrence counts toward maxTraversalNodes (15)!
    const shared = { label: "s", count: 1n }; // 1 box + 2 fields = 3 nodes per occurrence
    const smallShared = await slop["echo-vec"]([shared, shared]); // 1 vec + 2*3 = 7 nodes <= 15
    assert.deepEqual(smallShared, [
      { label: "s", count: 1n },
      { label: "s", count: 1n },
    ]);
    // 6 copies -> 1 + 6*3 = 19 nodes > 15 -> ResourceFailure R_SIZE!
    await assert.rejects(
      () => slop["echo-vec"]([shared, shared, shared, shared, shared, shared]),
      (err: any) => err.category === "ResourceFailure" && err.code === "R_SIZE",
    );

    // 6. Field named `constructor` + hyphenated `item-id` works safely
    const safeIn = Object.defineProperty(
      Object.defineProperty({}, "constructor", { value: "not-a-fn", enumerable: true, writable: true, configurable: true }),
      "item-id",
      { value: 41n, enumerable: true, writable: true, configurable: true },
    );
    const safeOut: any = await slop["echo-safe"](safeIn);
    assert.equal(Object.prototype.hasOwnProperty.call(safeOut, "constructor"), true);
    assert.equal(safeOut.constructor, "not-a-fn");
    assert.equal(safeOut["item-id"], 42n);

    // 7. Unit encoding `{ tag: "Unit" }`
    assert.deepEqual(await slop["echo-unit"]({ tag: "Unit" }), { tag: "Unit" });
    await assert.rejects(
      () => slop["echo-unit"](undefined),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
  } finally {
    await cleanup();
  }
});

test("rejects cyclic host input and Proxy throwing traps as BoundaryFailure", async () => {
  const src =
    "module cyc\n" +
    "export f\n\n" +
    "defn f [xs: Vec<Vec<Int>>] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000029"\n' +
    "  body\n" +
    "    length xs\n";
  const { slop, cleanup } = await compileAndLoad(src);
  try {
    const cycle: any[] = [];
    cycle.push(cycle);
    await assert.rejects(
      () => slop.f(cycle),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );

    const hostileProxy = new Proxy([], {
      getPrototypeOf() {
        throw new Error("trap boom");
      },
    });
    await assert.rejects(
      () => slop.f(hostileProxy),
      (err: any) => err.category === "BoundaryFailure" && err.code === "B_TYPE",
    );
  } finally {
    await cleanup();
  }
});

test("supports div/rem truncation & None on 0, Vec primitives, pure closures, map/fold under shared fuel, nested match, and structural equality", async () => {
  const src =
    "module ops\n" +
    "export Pair safe-div safe-rem vec-ops sum-with-bonus nested-match eq-pairs\n\n" +
    "record Pair\n" +
    '  id "018f0000-0000-7000-8000-000000000030"\n' +
    "  left: Int\n" +
    "  right: Vec<Int>\n\n" +
    "defn safe-div [a: Int, b: Int] -> Option<Int> ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000031"\n' +
    "  body\n" +
    "    div a b\n\n" +
    "defn safe-rem [a: Int, b: Int] -> Option<Int> ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000032"\n' +
    "  body\n" +
    "    rem a b\n\n" +
    "defn vec-ops [xs: Vec<Int>, extra: Int] -> Vec<Int> ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000033"\n' +
    "  body\n" +
    "    let pushed = vec-push xs extra\n" +
    "      vec-concat pushed [99]\n\n" +
    "defn double [n: Int] -> Int ! pure\n" +
    "  body\n" +
    "    * n 2\n\n" +
    "defn sum-with-bonus [xs: Vec<Int>, bonus: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000034"\n' +
    "  body\n" +
    "    let doubled = map xs double\n" +
    "      let add =\n" +
    "        fn [acc: Int, item: Int] -> Int ! pure\n" +
    "          + acc (+ item bonus)\n" +
    "        fold add 0 doubled\n\n" +
    "defn nested-match [r: Result<Option<Int>, ForeignError>] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000035"\n' +
    "  body\n" +
    "    match r\n" +
    "      case Ok (Some v)\n" +
    "        v\n" +
    "      case Ok None\n" +
    "        0\n" +
    "      case Err ForeignError.Rejected\n" +
    "        -1\n" +
    "      case Err ForeignError.InvalidOutput\n" +
    "        -2\n\n" +
    "defn eq-pairs [a: Pair, b: Pair] -> Bool ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000036"\n' +
    "  body\n" +
    "    = a b\n";

  const { slop, cleanup } = await compileAndLoad(src);
  try {
    // div & rem truncate toward zero, None on 0
    assert.deepEqual(await slop["safe-div"](-7n, 2n), { tag: "Some", value: -3n });
    assert.deepEqual(await slop["safe-rem"](-7n, 2n), { tag: "Some", value: -1n });
    assert.deepEqual(await slop["safe-div"](7n, 0n), { tag: "None" });
    assert.deepEqual(await slop["safe-rem"](7n, 0n), { tag: "None" });

    // vec-push & vec-concat
    assert.deepEqual(await slop["vec-ops"]([1n, 2n], 3n), [1n, 2n, 3n, 99n]);

    // map with first-class defn + fold with capturing fn closure
    // [1, 2, 3] -> doubled [2, 4, 6] -> +10 each -> 12 + 14 + 16 = 42
    assert.equal(await slop["sum-with-bonus"]([1n, 2n, 3n], 10n), 42n);

    // nested match over Result<Option<Int>, ForeignError>
    assert.equal(await slop["nested-match"]({ tag: "Ok", value: { tag: "Some", value: 7n } }), 7n);
    assert.equal(await slop["nested-match"]({ tag: "Ok", value: { tag: "None" } }), 0n);
    assert.equal(await slop["nested-match"]({ tag: "Err", error: { tag: "Rejected" } }), -1n);
    assert.equal(await slop["nested-match"]({ tag: "Err", error: { tag: "InvalidOutput" } }), -2n);

    // structural equality on records containing Vec<Int>
    assert.equal(
      await slop["eq-pairs"]({ left: 1n, right: [2n, 3n] }, { left: 1n, right: [2n, 3n] }),
      true,
    );
    assert.equal(
      await slop["eq-pairs"]({ left: 1n, right: [2n, 3n] }, { left: 1n, right: [2n, 4n] }),
      false,
    );
  } finally {
    await cleanup();
  }

  // Tight fuel budget must exhaust inside map/fold callback (shared invocation budget!)
  const tinyFuel: BuildProfile = { ...DEFAULT_PROFILE, maxFuel: 30 };
  const loaded2 = await compileAndLoad(src, tinyFuel);
  try {
    await assert.rejects(
      () => loaded2.slop["sum-with-bonus"]([1n, 2n, 3n, 4n, 5n], 1n),
      (err: any) => err.category === "ResourceFailure" && err.code === "R_FUEL",
    );
  } finally {
    await loaded2.cleanup();
  }
});

test("Stage 2 .d.mts type-checks positive and negative TypeScript host calls for records, enums, Result, Option, Vec, Unit", async () => {
  const { outDir, cleanup } = await compileAndLoad(BANKING_SOURCE);
  try {
    const consumer = path.join(outDir, "consumer.mts");
    await fs.writeFile(
      consumer,
      `import { slop, type Account, type TransferReceipt, type TransferError } from "./banking.mjs";\n\n` +
        `async function ok(): Promise<bigint> {\n` +
        `  const a: Account = { id: "A", pence: 1000n };\n` +
        `  const b: Account = { id: "B", pence: 250n };\n` +
        `  const res = await slop.transfer(a, b, 300n);\n` +
        `  if (res.tag === "Ok") {\n` +
        `    const r: TransferReceipt = res.value;\n` +
        `    return r.amount;\n` +
        `  }\n` +
        `  const e: TransferError = res.error;\n` +
        `  return e.tag === "InsufficientFunds" ? e.value : 0n;\n` +
        `}\n\n` +
        `// Negative TS checks:\n` +
        `// @ts-expect-error pence must be bigint, not number\n` +
        `void slop.transfer({ id: "A", pence: 100 }, { id: "B", pence: 20n }, 10n);\n` +
        `// @ts-expect-error missing field\n` +
        `void slop.transfer({ id: "A" }, { id: "B", pence: 20n }, 10n);\n` +
        `// @ts-expect-error wrong tag name on TransferError\n` +
        `const badErr: TransferError = { tag: "DoesNotExist" };\n` +
        `void ok;\n` +
        `void badErr;\n`,
      "utf8",
    );
    const tscPath = path.resolve("node_modules/.bin/tsc");
    await execFileAsync(
      tscPath,
      [
        "--noEmit",
        "--strict",
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "--target",
        "ES2024",
        consumer,
      ],
      { cwd: outDir },
    );
  } finally {
    await cleanup();
  }
});

test("filter and filter-map preserve order, duplicates, false payloads, input and callback contracts", async t => {
  const { slop, cleanup } = await compileAndLoad(`module selections
export positives flags

defn positive [x: Int] -> Bool ! pure
  requires != x 99
  body
    > x 0

defn positives [xs: Vec<Int>] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000821"
  body
    filter xs positive

defn flags [xs: Vec<Int>, threshold: Int] -> Vec<Bool> ! pure
  id "018f0000-0000-7000-8000-000000000822"
  body
    filter-map xs
      fn [x: Int] -> Option<Bool> ! pure
        if = x 0
          None
          Some (> x threshold)
`);
  t.after(cleanup);
  const input = Object.freeze([2n, -1n, 2n, 0n, 1n]);
  assert.deepEqual(await slop.positives(input), [2n, 2n, 1n]);
  assert.deepEqual(await slop.flags(input, 1n), [true, false, true, false]);
  assert.deepEqual(await slop.positives([]), []);
  assert.deepEqual(await slop.flags([0n], 1n), []);
  await assert.rejects(slop.positives([99n]), { code: "C_REQUIRES" });
});

test("string construction preflights exact scalar counts, signs and separators", async t => {
  const { slop, cleanup } = await compileAndLoad(`module strings
export join decimal size

defn join [xs: Vec<String>, sep: String] -> String ! pure
  id "018f0000-0000-7000-8000-000000000823"
  body
    string-join xs sep

defn decimal [x: Int] -> String ! pure
  id "018f0000-0000-7000-8000-000000000824"
  body
    int-to-string x

defn size [xs: Vec<String>] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000825"
  body
    string-length (string-join xs "🌍")
`, { ...DEFAULT_PROFILE, maxStringScalars: 3 });
  t.after(cleanup);
  assert.equal(await slop.join([], "🌍"), "");
  assert.equal(await slop.join(["abc"], "xyz"), "abc");
  assert.equal(await slop.join(["🍊", "🍏"], "🌍"), "🍊🌍🍏");
  assert.equal(await slop.size(["🍊", "🍏"]), 3n);
  assert.equal(await slop.join(["", "", ""], "!"), "!!");
  await assert.rejects(slop.join(["🍊", "🍏"], "🌍!"), { code: "R_SIZE" });
  for (const n of [0n, -99n, 999n]) assert.equal(await slop.decimal(n), String(n));
  for (const n of [-100n, 1000n]) await assert.rejects(slop.decimal(n), { code: "R_SIZE" });
});

test("integer helpers work beyond JS Number precision and sqrt shares fuel", async t => {
  const src = `module numbers
export root clamp decimal

defn root [x: Int] -> Option<Int> ! pure
  id "018f0000-0000-7000-8000-000000000826"
  body
    int-sqrt x

defn clamp [x: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000827"
  body
    int-min 10 (int-max 2 (int-abs x))

defn decimal [x: Int] -> String ! pure
  id "018f0000-0000-7000-8000-000000000828"
  body
    int-to-string x
`;
  const { slop, cleanup } = await compileAndLoad(src);
  t.after(cleanup);
  const n = 10n ** 120n + 23n;
  assert.equal(await slop.decimal(-n), String(-n));
  assert.equal(await slop.clamp(-5n), 5n);
  assert.equal(await slop.clamp(n), 10n);
  assert.equal(await slop.clamp(0n), 2n);
  assert.deepEqual(await slop.root(-1n), { tag: "None" });
  for (const x of [0n, 1n, 2n, 3n, 17n, n]) {
    assert.deepEqual(await slop.root(x * x), { tag: "Some", value: x });
    if (x > 0n) assert.deepEqual(await slop.root(x * x - 1n), { tag: "Some", value: x - 1n });
  }
  const tight = await compileAndLoad(src, { ...DEFAULT_PROFILE, maxFuel: 100 });
  t.after(tight.cleanup);
  await assert.rejects(tight.slop.root(n * n), { code: "R_FUEL" });
});

test("string-split preserves empty fields, Unicode scalars and vector limits", async t => {
  const mod = await compileAndLoad(`module pieces
export split sizes

defn split [s: String, sep: String] -> Vec<String> ! pure
  id "018f0000-0000-7000-8000-000000000910"
  body
    string-split s sep

defn sizes [s: String] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000911"
  body
    map (string-split s "🍐")
      fn [piece: String] -> Int ! pure
        string-length piece
`, { ...DEFAULT_PROFILE, maxVectorLength: 4 });
  t.after(mod.cleanup);
  const { split, sizes } = mod.slop;
  assert.deepEqual(await split("", ""), []);
  assert.deepEqual(await split("", "."), [""]);
  assert.deepEqual(await split("::a::::", "::"), ["", "a", "", ""]);
  assert.deepEqual(await split("a🍐e\u0301", ""), ["a", "🍐", "e", "\u0301"]);
  assert.deepEqual(await sizes("🍉a🍐🍐🍇"), [2n, 0n, 1n]);
  await assert.rejects(split("12345", ""), { code: "R_SIZE" });
  await assert.rejects(split("....", "."), { code: "R_SIZE" });
});

test("string-segments retains delimiters, counts scalars and bounds the output", async t => {
  const mod = await compileAndLoad(`module runs
export parts sizes

defn parts [s: String, cuts: String] -> Vec<String> ! pure
  id "018f0000-0000-7000-8000-000000000921"
  ensures = (string-join result "") s
  body
    string-segments s cuts

defn sizes [s: String] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000922"
  body
    map (string-segments s "🍏")
      fn [token: String] -> Int ! pure
        string-length token
`, { ...DEFAULT_PROFILE, maxVectorLength: 5 });
  t.after(mod.cleanup);
  const { parts, sizes } = mod.slop;
  assert.deepEqual(await parts("", "."), []);
  assert.deepEqual(await parts("ab🍇cd", ""), ["ab🍇cd"]);
  assert.deepEqual(await parts(",x.,", ".,,"), [",", "x", ".", ","]);
  assert.deepEqual(await parts("a🍇🍏🍏bc", "🍏"), ["a🍇", "🍏", "🍏", "bc"]);
  assert.deepEqual(await sizes("a🍇🍏🍏bc"), [2n, 1n, 1n, 2n]);
  assert.deepEqual(await parts("a*b*c", "*"), ["a", "*", "b", "*", "c"]);
  await assert.rejects(parts("a*b*c*", "*"), { code: "R_SIZE" });
});

test("string-utf8-length counts encoded bytes with fuel and integer limits", async t => {
  const src = `module encoded
export bytes

defn bytes [s: String] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000928"
  body
    string-utf8-length s
`;
  const normal = await compileAndLoad(src);
  t.after(normal.cleanup);
  for (const s of ["", "\0\x7f", "\x80\u07ff", "\u0800\uffff", "\u{10000}\u{10ffff}", "é", "e\u0301", "🌍\r\n"]) {
    assert.equal(await normal.slop.bytes(s), BigInt(Buffer.byteLength(s)));
  }
  const small = await compileAndLoad(src, { ...DEFAULT_PROFILE, maxIntBits: 3 });
  t.after(small.cleanup);
  assert.equal(await small.slop.bytes("🌍界"), 7n);
  await assert.rejects(small.slop.bytes("🌍🌍"), { code: "R_SIZE" });
  const tight = await compileAndLoad(src, { ...DEFAULT_PROFILE, maxFuel: 100 });
  t.after(tight.cleanup);
  await assert.rejects(tight.slop.bytes("a".repeat(70)), { code: "R_FUEL" });
});

test("vec-scan emits each new accumulator in order and shares the callback budget", async t => {
  const src = `module totals
export positions

defn advance [offset: Int, item: String] -> Int ! pure
  requires != item "stop"
  body
    + offset (string-utf8-length item)

defn positions [items: Vec<String>] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000929"
  body
    vec-scan advance 5 items
`;
  const normal = await compileAndLoad(src, { ...DEFAULT_PROFILE, maxVectorLength: 4 });
  t.after(normal.cleanup);
  assert.deepEqual(await normal.slop.positions([]), []);
  const items = ["a", "", "🌍", "é"];
  assert.deepEqual(await normal.slop.positions(items), [6n, 6n, 10n, 12n]);
  assert.deepEqual(items, ["a", "", "🌍", "é"]);
  await assert.rejects(normal.slop.positions(["a", "stop"]), { code: "C_REQUIRES" });
  const tight = await compileAndLoad(src, { ...DEFAULT_PROFILE, maxFuel: 100 });
  t.after(tight.cleanup);
  await assert.rejects(tight.slop.positions(Array(10).fill("a")), { code: "R_FUEL" });
});

test("batch operations preserve inputs, clamp bounds and preflight combined size", async t => {
  const mod = await compileAndLoad(`module batches
export collect

defn collect [xs: Vec<Vec<Int>>, first: Int, next: Int] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000999"
  body
    vec-flatten (vec-slice xs first next)
`, { ...DEFAULT_PROFILE, maxVectorLength: 4 });
  t.after(mod.cleanup);
  const { collect } = mod.slop;
  const xs = [[1n, 2n], [], [1n, 3n], [4n]];
  const big = 1n << 300n;
  assert.deepEqual(await collect([], 0n, 0n), []);
  assert.deepEqual(await collect(xs, -big, 3n), [1n, 2n, 1n, 3n]);
  assert.deepEqual(await collect(xs, 1n, big), [1n, 3n, 4n]);
  for (const [a, b] of [[big, big], [2n, 1n], [-9n, -1n], [1n, 2n]]) {
    assert.deepEqual(await collect(xs, a, b), []);
  }
  await assert.rejects(collect(xs, 0n, 4n), { code: "R_SIZE" });
  assert.deepEqual(xs, [[1n, 2n], [], [1n, 3n], [4n]]);
});
