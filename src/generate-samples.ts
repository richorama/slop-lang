import { relationRows } from "./relations.js";
import { reviewJson, type Sample } from "./behaviour.js";
import { formatType, typeKey, type FunctionIr, type ModuleIr, type SlopType } from "./ir.js";
import { DEFAULT_PROFILE, intBitLength } from "./profile.js";

export const SAMPLE_STRATEGIES = ["generic", "guided", "relations"] as const;
export type SampleStrategy = typeof SAMPLE_STRATEGIES[number];
export const DEFAULT_LIMIT = 256;
export const MAX_LIMIT = 4096;

// Read literals from checked expressions only. In particular, don't learn from
// examples, unrelated declarations, comments, spans, or the scoring oracle.
function domains(functions: FunctionIr[]) {
  const literals = new Set<bigint>();
  const ints = new Set([0n, 1n, -1n]);
  const strings = new Set(["A", "B", ""]);
  function visit(node: unknown): void {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const expr = node as Record<string, unknown>;
    if (expr.kind === "IntLit" && typeof expr.value === "bigint" && ints.size < 32) {
      const n = expr.value;
      literals.add(n);
      for (const v of [n, n - 1n, n + 1n]) {
        if (intBitLength(v) <= DEFAULT_PROFILE.maxIntBits) ints.add(v);
      }
    }
    if (expr.kind === "StringLit" && typeof expr.value === "string" && strings.size < 16 && expr.value.length <= 256) {
      strings.add(expr.value);
    }
    for (const [key, value] of Object.entries(expr)) {
      if (key !== "span" && key !== "type") visit(value);
    }
  }
  for (const fn of functions) visit([fn.requires, fn.body, fn.ensures]);
  for (const n of [2n, -2n, 10n, 100n]) ints.add(n);
  return { literals, ints: [...ints], strings: [...strings] };
}

// Flatten records into independent axes. Rebuild plain host values only when
// emitting a distinct row, never materialising the entire Cartesian product.
export function generateSamples(ir: ModuleIr, fn: FunctionIr, limit = DEFAULT_LIMIT, hints = [fn],
  strategy: SampleStrategy = "relations"): Sample[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error(`Expected challenge limit between 1 and ${MAX_LIMIT}`);
  }
  if (!SAMPLE_STRATEGIES.includes(strategy)) throw new Error(`Unknown sample strategy: ${strategy}`);
  const { literals, ints, strings } = domains(strategy === "generic" ? [] : hints);
  const paths = new Map<string, number>();
  const axes: unknown[][] = [];
  let stringIndex = 0, nodes = 0;
  function field(type: SlopType, path: string): (row: unknown[]) => unknown {
    if (++nodes > 128) throw new Error("Challenge input schema exceeds 128 nodes");
    if (type.kind === "Record") {
      const decl = ir.typeRegistry[typeKey(type.moduleName, type.name)];
      if (decl?.kind !== "RecordDecl") throw new Error(`Unknown record ${type.name}`);
      const fields = decl.fields.map(f => [f.name, field(f.type, `${path}.${f.name}`)] as const);
      return row => Object.fromEntries(fields.map(([key, build]) => [key, build(row)]));
    }
    let values: unknown[];
    switch (type.kind) {
      case "Bool": values = [false, true]; break;
      case "Int": values = ints; break;
      case "String": {
        // Start with distinct strings, but vary each axis across all values.
        const offset = stringIndex++ % strings.length;
        values = strings.slice(offset).concat(strings.slice(0, offset));
        break;
      }
      case "Unit": values = [{ tag: "Unit" }]; break;
      case "ForeignError": values = [{ tag: "Rejected" }, { tag: "InvalidOutput" }]; break;
      case "Enum": {
        const decl = ir.typeRegistry[typeKey(type.moduleName, type.name)];
        if (decl?.kind !== "EnumDecl" || decl.cases.some(c => c.payloadType)) {
          throw new Error(`Challenge requires a payload-free enum: ${type.name}`);
        }
        values = decl.cases.map(c => ({ tag: c.name }));
        break;
      }
      default: throw new Error(`Unsupported challenge input: ${formatType(type)}`);
    }
    const index = axes.push(values) - 1;
    if (type.kind === "Int") paths.set(path, index);
    return row => row[index];
  }
  const params = fn.params.map((p, i) => field(p.type, String(i)));
  const samples: Sample[] = [];
  const seen = new Set<string>();
  const extra = strategy === "relations" ? relationRows(hints, paths, axes, literals) : undefined;
  function emit(row: unknown[]) {
    const key = reviewJson(row);
    if (seen.has(key)) return false;
    seen.add(key);
    samples.push({ label: `generated-${samples.length + 1}`, args: params.map(build => build(row)) });
    return true;
  }
  function insertRelation() {
    if (!extra) return false;
    for (let item = extra.next(); !item.done; item = extra.next()) {
      if (emit(item.value)) return true;
    }
    return false;
  }
  // Preserve the initial smoke-test rows and reserve about one in four
  // subsequent places for arithmetic relations, not an extra execution budget.
  function add(row: number[]) {
    if (samples.length >= limit) return;
    if (!emit(row.map((index, i) => axes[i]![index]))) return;
    const count = samples.length;
    if (count < limit && count >= 7 && count % 4 === 3) insertRelation();
  }
  // Anchor common boundaries together (e.g. x == y == threshold), then
  // perturb one field at a time. This also works for constants deep in records.
  const zeros = axes.map(() => 0);
  add(zeros);
  const width = Math.max(0, ...axes.map(a => a.length));
  for (let n = 1; n < width && samples.length < limit; n++) {
    const diagonal = axes.map(a => n % a.length);
    add(diagonal);
    for (let i = 0; i < axes.length && samples.length < limit; i++) {
      add(zeros.with(i, diagonal[i]!));
      add(diagonal.with(i, 0));
      add(diagonal.with(i, (n + 1) % axes[i]!.length));
    }
  }
  // A fixed seed mixes axes without favouring the last parameter. Finish
  // small domains in order if repeated draws would otherwise waste budget.
  let state = 42;
  function draw(size: number) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * size);
  }
  const total = axes.reduce((n, a) => Math.min(limit, n * a.length), 1);
  for (let i = 0; i < total * 2 && samples.length < total; i++) add(axes.map(a => draw(a.length)));
  for (let i = 0; i < total && samples.length < limit; i++) {
    let rank = i;
    add(axes.map(a => {
      const digit = rank % a.length;
      rank = Math.floor(rank / a.length);
      return digit;
    }));
  }
  // A derived boundary can also fall outside a small literal domain.
  while (samples.length < limit && insertRelation()) { /* drain remaining hints */ }
  return samples;
}
