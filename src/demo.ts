import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { apply, compare, inspect, review } from "./edit.js";

// Use the installed assets, not the caller's working tree. Both writes and
// structural approval are confined to the disposable example.
export async function demo() {
  const root = path.resolve(import.meta.dirname, "../..");
  const original = path.join(root, "examples/commerce");
  const asset = (name: string) => path.join(root, "changebench", name);
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-demo-"));
  try {
    await fs.cp(original, dir, { recursive: true });
    const file = path.join(dir, "shipping.slop");
    const { handle } = await inspect(file, "fee");
    const edit = [file, "fee", handle, asset("premium.expr"), "--generated"] as const;
    const request = asset("premium.change");
    const local = await review(...edit, request);
    if (!local.approval) throw new Error("Expected the bundled delivery offer to pass review");
    await apply(...edit, local.approval, request);

    const checkout = path.join(dir, "checkout.slop");
    const source = await fs.readFile(checkout, "utf8");
    const compareOrders = (samples: string) => compare(original, dir, "checkout.quote", samples, asset("checkout.change"));
    const named = asset("checkout.json");
    // Introduce a separate caller mistake after applying the correct fee.
    const wrong = source.replace("(field order :blocked) net", "order.blocked (eligible order net)");
    await fs.writeFile(checkout, wrong + `
defn eligible [order: Order, net: Int] -> Int ! pure
  body
    if order.premium
      order.subtotal
      net
`);
    const broken = await compareOrders(named);
    const violated = broken.contract?.clauses.find(c => c.status === "violated");
    const witness = violated?.witness;
    const examples = broken.examples.after;
    if (!witness || !examples.length || !examples.every(e => e.outcome === "pass")) {
      throw new Error("Expected a checkout counterexample despite passing examples");
    }
    await fs.writeFile(checkout, source);
    const fixed = await compareOrders(named);
    const generated = await compareOrders("--generated");
    return {
      ok: local.ok && !broken.ok && fixed.ok && generated.ok,
      local: { target: "shipping.fee", ok: local.ok },
      broken: { target: "checkout.quote", ok: broken.ok, examplesPassed: examples.length,
        request: "checkout.change", line: violated.line, witness },
      fixed: { named: fixed.behaviour.sampled, generated: generated.behaviour.sampled,
        namedPassed: fixed.ok, generatedPassed: generated.ok, clauses: generated.contract!.clauses.length },
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export function describeDemo(result: Awaited<ReturnType<typeof demo>>) {
  const { broken, fixed } = result;
  const { args, before, after } = broken.witness;
  const order = args[0] as { subtotal: bigint; discount: bigint };
  const quote = (value: unknown) => (value as { delivery: bigint }).delivery;
  return [
    "Offer: free base delivery from 3000p for premium customers, after discounts.",
    `PASS shipping.fee: local request and ${broken.examplesPassed} application examples pass.`,
    `FAIL checkout.quote: caller used subtotal instead of net (${broken.request}:${broken.line}).`,
    `     ${order.subtotal}p - ${order.discount}p discount = ${order.subtotal - order.discount}p: delivery changed from ${quote(before)}p to ${quote(after)}p.`,
    `${result.ok ? "PASS" : "FAIL"} Corrected caller: ${fixed.clauses} clauses on ${fixed.named} named and ${fixed.generated} generated orders.`,
    "Sampled evidence, not proof. No project files changed. Use --json for the witness.",
  ].join("\n");
}
