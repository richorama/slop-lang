import type { ExprIr, FunctionIr } from "./ir.js";
import { DEFAULT_PROFILE, intBitLength } from "./profile.js";

// A comparison's boundary is offset + sum(coefficient[i] * input[i]) == 0.
// These are input suggestions, never a substitute for executing the predicate.
interface Linear {
  offset: bigint;
  terms: Map<number, bigint>;
}
const constant = (offset: bigint): Linear => ({ offset, terms: new Map() });
const fits = (n: bigint) => intBitLength(n) <= DEFAULT_PROFILE.maxIntBits;

function combine(a: Linear, b: Linear, scale: bigint): Linear | undefined {
  const offset = a.offset + scale * b.offset;
  if (!fits(offset)) return;
  const terms = new Map(a.terms);
  for (const [axis, coeff] of b.terms) {
    const value = (terms.get(axis) ?? 0n) + scale * coeff;
    if (!fits(value)) return;
    if (value === 0n) terms.delete(axis);
    else terms.set(axis, value);
  }
  return { offset, terms };
}

// Parameter IDs are local to one checked revision; match each version back to
// the shared input shape by parameter position and record field path instead.
function boundaries(fn: FunctionIr, paths: Map<string, number>) {
  const params = new Map(fn.params.map((p, i) => [p.varId, i]));
  const locals = new Map<number, Linear>();
  const found: Linear[] = [];
  function read(expr: ExprIr): Linear | undefined {
    if (expr.kind === "IntLit") return constant(expr.value);
    if (expr.kind === "VarRef" && locals.has(expr.varId)) return locals.get(expr.varId);
    if ((expr.kind === "Field" || expr.kind === "VarRef") && expr.type.kind === "Int") {
      const fields = [];
      let ref: ExprIr = expr;
      while (ref.kind === "Field") {
        fields.unshift(ref.fieldName);
        ref = ref.target;
      }
      if (ref.kind !== "VarRef") return;
      const pos = params.get(ref.varId);
      if (pos === undefined) return;
      const axis = paths.get([pos, ...fields].join("."));
      if (axis !== undefined) return { offset: 0n, terms: new Map([[axis, 1n]]) };
      return;
    }
    if (expr.kind !== "PrimCall" || expr.type.kind !== "Int") return;
    const [left, right] = expr.args;
    const a = left && read(left);
    if (!a) return;
    if (expr.op === "-" && !right) return combine(constant(0n), a, -1n);
    const b = right && read(right);
    if (!b) return;
    if (expr.op === "+" || expr.op === "-") return combine(a, b, expr.op === "+" ? 1n : -1n);
    if (expr.op === "*") {
      if (!a.terms.size) return combine(constant(0n), b, a.offset);
      if (!b.terms.size) return combine(constant(0n), a, b.offset);
    }
  }
  function directInput(expr: ExprIr) {
    return expr.kind === "Field" || (expr.kind === "VarRef" && params.has(expr.varId));
  }
  function visit(expr: ExprIr): void {
    if (found.length >= 32) return;
    switch (expr.kind) {
      case "PrimCall": {
        const [left, right] = expr.args;
        if (left?.type.kind === "Int" && right && ["=", "!=", "<", ">", "<=", ">="].includes(expr.op)) {
          const a = read(left), b = read(right);
          const relation = a && b && combine(a, b, -1n);
          // Direct x vs literal boundaries are already in the guided pool.
          const simple = (left.kind === "IntLit" && directInput(right)) ||
            (right.kind === "IntLit" && directInput(left));
          if (relation?.terms.size && !simple) found.push(relation);
        }
        expr.args.forEach(visit);
        break;
      }
      case "Let": {
        visit(expr.init);
        const value = read(expr.init);
        if (value) locals.set(expr.varId, value);
        visit(expr.body);
        locals.delete(expr.varId);
        break;
      }
      case "If": visit(expr.condition); visit(expr.thenBranch); visit(expr.elseBranch); break;
      case "Cond":
        for (const c of expr.cases) { visit(c.predicate); visit(c.value); }
        visit(expr.elseBranch);
        break;
      case "Match": visit(expr.subject); expr.arms.forEach(arm => visit(arm.body)); break;
      case "Fn": visit(expr.body); break;
      case "Construct": if (expr.payload) visit(expr.payload); break;
      case "RecordInit": expr.fields.forEach(f => visit(f.value)); break;
      case "With": visit(expr.target); expr.updates.forEach(f => visit(f.value)); break;
      case "Field": visit(expr.target); break;
      case "Vector": expr.elements.forEach(visit); break;
      case "IndirectCall": visit(expr.callee); expr.args.forEach(visit); break;
      case "UserCall": expr.args.forEach(visit); break;
    }
  }
  [fn.body, ...fn.requires, ...fn.ensures].forEach(visit);
  return found;
}

export function* relationRows(functions: FunctionIr[], paths: Map<string, number>, axes: unknown[][], literals: Set<bigint>) {
  const relations = functions.flatMap(fn => boundaries(fn, paths));
  // Try small positive assignments first. Keep both signs around a truncated
  // bigint quotient to straddle negative and non-integral thresholds too.
  // Vary up to three flags independently at a derived boundary. Tying all
  // flags to the seed can otherwise make an entire offer unreachable (e.g.
  // every premium order at a boundary also has a blocked destination).
  const flags = axes.flatMap((a, i) => typeof a[0] === "boolean" ? [i] : []).slice(0, 3);
  if (!relations.length) {
    // Without a linear boundary (e.g. a rounded percentage), the ordinary
    // diagonal rows can tie all flags together. Cross each literal with one
    // active flag, keeping unrelated amounts small rather than all equal.
    if (flags.length < 2 || !paths.size) return;
    for (const seed of [0n, 1n]) {
      const base = axes.map(a => typeof a[0] === "bigint" ? seed : a[0]);
      for (const n of literals) {
        if (n === seed) continue;
        for (const axis of paths.values()) {
          for (const flag of flags) yield base.with(axis, n).with(flag, true);
        }
      }
    }
    return;
  }
  let attempts = 0;
  for (const seed of [1n, 0n, 2n, -1n, 10n]) {
    const base = axes.map(a => typeof a[0] === "bigint" ? seed : typeof a[0] === "boolean" ? seed > 0n : a[0]);
    for (const delta of [0n, 1n, -1n]) {
      for (const { terms, offset } of relations) {
        let total = offset;
        for (const coeff of terms.values()) total += seed * coeff;
        for (const [axis, coeff] of terms) {
          const value = (seed * coeff - total) / coeff + delta;
          if (!fits(value)) continue;
          const row = base.with(axis, value);
          for (let mask = 0; mask < 1 << flags.length; mask++) {
            if (++attempts > 1024) return;
            const variant = row.slice();
            flags.forEach((index, bit) => { if (mask & (1 << bit)) variant[index] = !row[index]; });
            yield variant;
          }
        }
      }
    }
  }
}
