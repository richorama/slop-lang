export function generateRuntimeMjs(): string {
  return `/*!
MIT License

Copyright (c) 2026 Richard Astbury

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// slop-lang Stage 2 standalone ES module runtime (no compiler dependency).

export class SlopFailure extends Error {
  constructor(category, code, declarationId, location, detail) {
    const msg = category + " [" + code + "]: " + detail;
    super(msg);
    this.name = "SlopFailure";
    this.category = category;
    this.code = code;
    this.declarationId = declarationId ?? null;
    this.location = location ?? null;
  }
}

export const UNIT = Object.freeze({ tag: "Unit" });

export function createBudget(profile, trace) {
  const maxIntBits = profile.maxIntBits;
  return {
    trace,
    fuelRemaining: profile.maxFuel,
    callDepth: 0,
    maxCallDepth: profile.maxCallDepth,
    maxIntBits,
    intLimit: 1n << BigInt(maxIntBits),
    maxStringScalars: profile.maxStringScalars,
    maxVectorLength: profile.maxVectorLength,
    maxTraversalDepth: profile.maxTraversalDepth,
    maxTraversalNodes: profile.maxTraversalNodes,
  };
}

export function chargeFuel(budget, ticks, declarationId, location) {
  budget.trace?.charge(location, ticks, budget.fuelRemaining);
  budget.fuelRemaining -= ticks;
  if (budget.fuelRemaining < 0) {
    throw new SlopFailure("ResourceFailure", "R_FUEL", declarationId, location, "fuel budget exhausted");
  }
}

export function enterCall(budget, declarationId, location) {
  budget.callDepth += 1;
  if (budget.callDepth > budget.maxCallDepth) {
    budget.callDepth -= 1;
    throw new SlopFailure("ResourceFailure", "R_DEPTH", declarationId, location, "call depth limit exceeded");
  }
  chargeFuel(budget, 1, declarationId, location);
  budget.trace?.stack.push(location);
}

export function exitCall(budget) {
  budget.trace?.stack.pop();
  budget.callDepth -= 1;
}

export function checkArity(actual, expected, declarationId, location) {
  if (actual !== expected) {
    throw new SlopFailure(
      "BoundaryFailure",
      "B_ARITY",
      declarationId,
      location,
      "expected " + expected + " argument(s), received " + actual,
    );
  }
}

export function contractFailure(code, declarationId, location) {
  const detail = code === "C_REQUIRES" ? "precondition failed" : "postcondition failed";
  return new SlopFailure("ContractFailure", code, declarationId, location, detail);
}

function absBigInt(n) {
  return n < 0n ? -n : n;
}

export function bitLength(n) {
  const a = absBigInt(n);
  if (a === 0n) return 1;
  return a.toString(2).length;
}

export function checkIntPreflight(budget, n, declarationId, location) {
  // O(1) V8 preflight before exact bit-length calculation (spec §10): strict -limit < n < limit
  if (n >= budget.intLimit || n <= -budget.intLimit) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
}

export function validateIntInput(budget, val, declarationId, location) {
  if (typeof val !== "bigint") {
    throw new SlopFailure("BoundaryFailure", "B_TYPE", declarationId, location, "expected bigint for Int");
  }
  chargeFuel(budget, 1, declarationId, location);
  checkIntPreflight(budget, val, declarationId, location);
  const bits = bitLength(val);
  chargeFuel(budget, Math.ceil(bits / 64), declarationId, location);
  return val;
}

export function validateBoolInput(budget, val, declarationId, location) {
  if (typeof val !== "boolean") {
    throw new SlopFailure("BoundaryFailure", "B_TYPE", declarationId, location, "expected boolean for Bool");
  }
  chargeFuel(budget, 1, declarationId, location);
  return val;
}

export function validateStringInput(budget, val, declarationId, location) {
  if (typeof val !== "string") {
    throw new SlopFailure("BoundaryFailure", "B_TYPE", declarationId, location, "expected string for String");
  }
  if (val.length > budget.maxStringScalars * 2) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
  }
  let scalars = 0;
  for (let i = 0; i < val.length; i++) {
    const cu = val.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      if (i + 1 >= val.length) {
        throw new SlopFailure("BoundaryFailure", "B_TYPE", declarationId, location, "string contains unpaired surrogate");
      }
      const next = val.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        throw new SlopFailure("BoundaryFailure", "B_TYPE", declarationId, location, "string contains unpaired surrogate");
      }
      i += 1;
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      throw new SlopFailure("BoundaryFailure", "B_TYPE", declarationId, location, "string contains unpaired surrogate");
    }
    scalars += 1;
    if (scalars > budget.maxStringScalars) {
      throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
    }
    chargeFuel(budget, 1, declarationId, location);
  }
  chargeFuel(budget, 1, declarationId, location);
  return { value: val, scalars };
}

export function createBoundaryState() {
  return { nodes: 0, ancestors: new Set() };
}

function boundaryFail(declarationId, location, detail) {
  return new SlopFailure("BoundaryFailure", "B_TYPE", declarationId, location, detail);
}

function invariantFail(declarationId, location, detail) {
  return new SlopFailure("RuntimeFailure", "X_INVARIANT", declarationId, location, detail);
}

function bumpBoundaryNode(budget, state, depth, declarationId, location) {
  if (depth > budget.maxTraversalDepth) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "boundary traversal depth limit exceeded");
  }
  state.nodes += 1;
  if (state.nodes > budget.maxTraversalNodes) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "boundary traversal node limit exceeded");
  }
  chargeFuel(budget, 1, declarationId, location);
}

function readPlainObjectProps(raw, declarationId, location) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw boundaryFail(declarationId, location, "expected plain object");
  }
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) {
    throw boundaryFail(declarationId, location, "expected plain object with Object.prototype or null prototype");
  }
  const keys = Reflect.ownKeys(raw);
  const props = new Map();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof k !== "string") {
      throw boundaryFail(declarationId, location, "symbol keys are not allowed on host objects");
    }
    const desc = Object.getOwnPropertyDescriptor(raw, k);
    if (!desc || desc.enumerable !== true || !("value" in desc) || desc.get || desc.set) {
      throw boundaryFail(declarationId, location, "property '" + k + "' must be an own enumerable data property");
    }
    props.set(k, desc.value);
  }
  return props;
}

function validateInputInner(budget, schema, raw, depth, state, declarationId, location) {
  bumpBoundaryNode(budget, state, depth, declarationId, location);

  switch (schema.kind) {
    case "Int": {
      if (typeof raw !== "bigint") {
        throw boundaryFail(declarationId, location, "expected bigint for Int");
      }
      checkIntPreflight(budget, raw, declarationId, location);
      const bits = bitLength(raw);
      chargeFuel(budget, Math.ceil(bits / 64), declarationId, location);
      return raw;
    }
    case "Bool": {
      if (typeof raw !== "boolean") {
        throw boundaryFail(declarationId, location, "expected boolean for Bool");
      }
      return raw;
    }
    case "String": {
      // validateStringInput charges 1 extra tick; reuse scalar validation directly
      if (typeof raw !== "string") {
        throw boundaryFail(declarationId, location, "expected string for String");
      }
      if (raw.length > budget.maxStringScalars * 2) {
        throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
      }
      let scalars = 0;
      for (let i = 0; i < raw.length; i++) {
        const cu = raw.charCodeAt(i);
        if (cu >= 0xd800 && cu <= 0xdbff) {
          if (i + 1 >= raw.length) {
            throw boundaryFail(declarationId, location, "string contains unpaired surrogate");
          }
          const next = raw.charCodeAt(i + 1);
          if (next < 0xdc00 || next > 0xdfff) {
            throw boundaryFail(declarationId, location, "string contains unpaired surrogate");
          }
          i += 1;
        } else if (cu >= 0xdc00 && cu <= 0xdfff) {
          throw boundaryFail(declarationId, location, "string contains unpaired surrogate");
        }
        scalars += 1;
        if (scalars > budget.maxStringScalars) {
          throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
        }
        chargeFuel(budget, 1, declarationId, location);
      }
      return { value: raw, scalars };
    }
    case "Unit": {
      if (state.ancestors.has(raw)) {
        throw boundaryFail(declarationId, location, "cyclic object reference at boundary");
      }
      const props = readPlainObjectProps(raw, declarationId, location);
      if (props.size !== 1 || props.get("tag") !== "Unit") {
        throw boundaryFail(declarationId, location, "expected { tag: 'Unit' } for Unit");
      }
      return UNIT;
    }
    case "ForeignError": {
      if (state.ancestors.has(raw)) {
        throw boundaryFail(declarationId, location, "cyclic object reference at boundary");
      }
      const props = readPlainObjectProps(raw, declarationId, location);
      const tag = props.get("tag");
      if (props.size !== 1 || (tag !== "Rejected" && tag !== "InvalidOutput")) {
        throw boundaryFail(declarationId, location, "expected ForeignError tag 'Rejected' or 'InvalidOutput'");
      }
      return { tag };
    }
    case "Vec": {
      if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype) {
        throw boundaryFail(declarationId, location, "expected same-realm dense Array for Vec");
      }
      if (state.ancestors.has(raw)) {
        throw boundaryFail(declarationId, location, "cyclic array reference at boundary");
      }
      const len = raw.length;
      if (len > budget.maxVectorLength) {
        throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "vector length limit exceeded");
      }
      const ownKeys = Reflect.ownKeys(raw);
      let elemCount = 0;
      for (let i = 0; i < ownKeys.length; i++) {
        const k = ownKeys[i];
        if (typeof k !== "string") {
          throw boundaryFail(declarationId, location, "symbol keys are not allowed on host arrays");
        }
        if (k === "length") continue;
        const idx = Number(k);
        if (!Number.isInteger(idx) || idx < 0 || idx >= len || String(idx) !== k) {
          throw boundaryFail(declarationId, location, "extra property '" + k + "' is not allowed on host array");
        }
        elemCount += 1;
      }
      if (elemCount !== len) {
        throw boundaryFail(declarationId, location, "sparse array holes are not allowed for Vec");
      }
      state.ancestors.add(raw);
      try {
        const out = new Array(len);
        for (let i = 0; i < len; i++) {
          const desc = Object.getOwnPropertyDescriptor(raw, String(i));
          if (!desc || desc.enumerable !== true || !("value" in desc) || desc.get || desc.set) {
            throw boundaryFail(declarationId, location, "array element " + i + " must be an own enumerable data property");
          }
          out[i] = validateInputInner(budget, schema.element, desc.value, depth + 1, state, declarationId, location);
        }
        return out;
      } finally {
        state.ancestors.delete(raw);
      }
    }
    case "Option": {
      if (state.ancestors.has(raw)) {
        throw boundaryFail(declarationId, location, "cyclic object reference at boundary");
      }
      const props = readPlainObjectProps(raw, declarationId, location);
      const tag = props.get("tag");
      if (tag === "None") {
        if (props.size !== 1) {
          throw boundaryFail(declarationId, location, "Option None must only have property 'tag'");
        }
        return { tag: "None" };
      }
      if (tag === "Some") {
        if (props.size !== 2 || !props.has("value")) {
          throw boundaryFail(declarationId, location, "Option Some must have exact properties 'tag' and 'value'");
        }
        state.ancestors.add(raw);
        try {
          const val = validateInputInner(budget, schema.inner, props.get("value"), depth + 1, state, declarationId, location);
          return { tag: "Some", value: val };
        } finally {
          state.ancestors.delete(raw);
        }
      }
      throw boundaryFail(declarationId, location, "expected Option tag 'None' or 'Some'");
    }
    case "Result": {
      if (state.ancestors.has(raw)) {
        throw boundaryFail(declarationId, location, "cyclic object reference at boundary");
      }
      const props = readPlainObjectProps(raw, declarationId, location);
      const tag = props.get("tag");
      if (tag === "Ok") {
        if (props.size !== 2 || !props.has("value")) {
          throw boundaryFail(declarationId, location, "Result Ok must have exact properties 'tag' and 'value'");
        }
        state.ancestors.add(raw);
        try {
          const val = validateInputInner(budget, schema.ok, props.get("value"), depth + 1, state, declarationId, location);
          return { tag: "Ok", value: val };
        } finally {
          state.ancestors.delete(raw);
        }
      }
      if (tag === "Err") {
        if (props.size !== 2 || !props.has("error")) {
          throw boundaryFail(declarationId, location, "Result Err must have exact properties 'tag' and 'error'");
        }
        state.ancestors.add(raw);
        try {
          const errVal = validateInputInner(budget, schema.err, props.get("error"), depth + 1, state, declarationId, location);
          return { tag: "Err", error: errVal };
        } finally {
          state.ancestors.delete(raw);
        }
      }
      throw boundaryFail(declarationId, location, "expected Result tag 'Ok' or 'Err'");
    }
    case "Record": {
      if (state.ancestors.has(raw)) {
        throw boundaryFail(declarationId, location, "cyclic object reference at boundary");
      }
      const props = readPlainObjectProps(raw, declarationId, location);
      if (props.size !== schema.fields.length) {
        throw boundaryFail(declarationId, location, "record property count mismatch");
      }
      for (let i = 0; i < schema.fields.length; i++) {
        const fname = schema.fields[i][0];
        if (!props.has(fname)) {
          throw boundaryFail(declarationId, location, "missing record field '" + fname + "'");
        }
      }
      state.ancestors.add(raw);
      try {
        const rec = Object.create(null);
        for (let i = 0; i < schema.fields.length; i++) {
          const fname = schema.fields[i][0];
          const fschema = schema.fields[i][1];
          const fval = validateInputInner(budget, fschema, props.get(fname), depth + 1, state, declarationId, location);
          Object.defineProperty(rec, fname, {
            value: fval,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return rec;
      } finally {
        state.ancestors.delete(raw);
      }
    }
    case "Enum": {
      if (state.ancestors.has(raw)) {
        throw boundaryFail(declarationId, location, "cyclic object reference at boundary");
      }
      const props = readPlainObjectProps(raw, declarationId, location);
      const tag = props.get("tag");
      if (typeof tag !== "string" || !Object.prototype.hasOwnProperty.call(schema.cases, tag)) {
        throw boundaryFail(declarationId, location, "unknown enum tag");
      }
      const payloadSchema = schema.cases[tag];
      if (payloadSchema === null) {
        if (props.size !== 1) {
          throw boundaryFail(declarationId, location, "zero-payload enum case '" + tag + "' must only have property 'tag'");
        }
        return { tag };
      }
      if (props.size !== 2 || !props.has("value")) {
        throw boundaryFail(declarationId, location, "payload enum case '" + tag + "' must have exact properties 'tag' and 'value'");
      }
      state.ancestors.add(raw);
      try {
        const val = validateInputInner(budget, payloadSchema, props.get("value"), depth + 1, state, declarationId, location);
        return { tag, value: val };
      } finally {
        state.ancestors.delete(raw);
      }
    }
    default:
      throw invariantFail(declarationId, location, "unknown input schema kind");
  }
}

export function validateInput(budget, schema, raw, declarationId, location, state) {
  const st = state || createBoundaryState();
  try {
    return validateInputInner(budget, schema, raw, 0, st, declarationId, location);
  } catch (err) {
    if (err instanceof SlopFailure) throw err;
    throw boundaryFail(declarationId, location, "host object threw during validation");
  }
}

function defineHostProp(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function exportOutputInner(budget, schema, val, depth, state, declarationId, location) {
  bumpBoundaryNode(budget, state, depth, declarationId, location);

  switch (schema.kind) {
    case "Int": {
      if (typeof val !== "bigint") {
        throw invariantFail(declarationId, location, "internal Int value is not a bigint");
      }
      return val;
    }
    case "Bool": {
      if (typeof val !== "boolean") {
        throw invariantFail(declarationId, location, "internal Bool value is not a boolean");
      }
      return val;
    }
    case "String": {
      if (!val || typeof val.value !== "string") {
        throw invariantFail(declarationId, location, "internal String value is malformed");
      }
      return val.value;
    }
    case "Unit": {
      if (!val || val.tag !== "Unit") {
        throw invariantFail(declarationId, location, "internal Unit value is malformed");
      }
      return { tag: "Unit" };
    }
    case "ForeignError": {
      if (!val || (val.tag !== "Rejected" && val.tag !== "InvalidOutput")) {
        throw invariantFail(declarationId, location, "internal ForeignError value is malformed");
      }
      return { tag: val.tag };
    }
    case "Vec": {
      if (!Array.isArray(val)) {
        throw invariantFail(declarationId, location, "internal Vec value is not an array");
      }
      const out = new Array(val.length);
      for (let i = 0; i < val.length; i++) {
        out[i] = exportOutputInner(budget, schema.element, val[i], depth + 1, state, declarationId, location);
      }
      return out;
    }
    case "Option": {
      if (!val || (val.tag !== "None" && val.tag !== "Some")) {
        throw invariantFail(declarationId, location, "internal Option value is malformed");
      }
      if (val.tag === "None") return { tag: "None" };
      return {
        tag: "Some",
        value: exportOutputInner(budget, schema.inner, val.value, depth + 1, state, declarationId, location),
      };
    }
    case "Result": {
      if (!val || (val.tag !== "Ok" && val.tag !== "Err")) {
        throw invariantFail(declarationId, location, "internal Result value is malformed");
      }
      if (val.tag === "Ok") {
        return {
          tag: "Ok",
          value: exportOutputInner(budget, schema.ok, val.value, depth + 1, state, declarationId, location),
        };
      }
      return {
        tag: "Err",
        error: exportOutputInner(budget, schema.err, val.error, depth + 1, state, declarationId, location),
      };
    }
    case "Record": {
      if (typeof val !== "object" || val === null) {
        throw invariantFail(declarationId, location, "internal Record value is malformed");
      }
      const out = {};
      for (let i = 0; i < schema.fields.length; i++) {
        const fname = schema.fields[i][0];
        const fschema = schema.fields[i][1];
        if (!Object.prototype.hasOwnProperty.call(val, fname)) {
          throw invariantFail(declarationId, location, "internal Record missing field '" + fname + "'");
        }
        defineHostProp(
          out,
          fname,
          exportOutputInner(budget, fschema, val[fname], depth + 1, state, declarationId, location),
        );
      }
      return out;
    }
    case "Enum": {
      if (!val || typeof val.tag !== "string" || !Object.prototype.hasOwnProperty.call(schema.cases, val.tag)) {
        throw invariantFail(declarationId, location, "internal Enum value is malformed");
      }
      const payloadSchema = schema.cases[val.tag];
      if (payloadSchema === null) {
        return { tag: val.tag };
      }
      return {
        tag: val.tag,
        value: exportOutputInner(budget, payloadSchema, val.value, depth + 1, state, declarationId, location),
      };
    }
    default:
      throw invariantFail(declarationId, location, "unknown output schema kind");
  }
}

export function exportOutput(budget, schema, val, declarationId, location) {
  const state = createBoundaryState();
  return exportOutputInner(budget, schema, val, 0, state, declarationId, location);
}

export function makeStr(value, scalars, budget) {
  budget.trace?.string(scalars);
  return { value, scalars };
}

export function unwrapStr(s) {
  return s.value;
}

export function makeRecord(budget, entries, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  const rec = Object.create(null);
  for (let i = 0; i < entries.length; i++) {
    Object.defineProperty(rec, entries[i][0], {
      value: entries[i][1],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return rec;
}

export function updateRecord(budget, target, updates, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  const rec = Object.create(null);
  const keys = Object.keys(target);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    Object.defineProperty(rec, k, {
      value: target[k],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (let i = 0; i < updates.length; i++) {
    Object.defineProperty(rec, updates[i][0], {
      value: updates[i][1],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return rec;
}

export function preflightVecLen(budget, len, declarationId, location) {
  if (len > budget.maxVectorLength) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "vector length limit exceeded");
  }
  chargeFuel(budget, 1 + len, declarationId, location);
  budget.trace?.vector(len);
}

export function vecLen(budget, v, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  return BigInt(v.length);
}

export function vecAt(budget, v, idx, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  if (idx < 0n || idx >= BigInt(v.length)) {
    return { tag: "None" };
  }
  return { tag: "Some", value: v[Number(idx)] };
}

export function vecPush(budget, v, item, declarationId, location) {
  const newLen = v.length + 1;
  preflightVecLen(budget, newLen, declarationId, location);
  const out = [...v, item];
  budget.trace?.copied(location, v.length);
  return out;
}

export function vecConcat(budget, a, b, declarationId, location) {
  const newLen = a.length + b.length;
  preflightVecLen(budget, newLen, declarationId, location);
  const out = a.concat(b);
  budget.trace?.copied(location, newLen);
  return out;
}

// Pay for the outer traversal even if all chunks are empty. Bound and
// charge the entire output before allocating it; no variadic JS calls.
export function vecFlatten(budget, chunks, declarationId, location) {
  chargeFuel(budget, chunks.length, declarationId, location);
  let len = 0;
  for (const chunk of chunks) len += chunk.length;
  preflightVecLen(budget, len, declarationId, location);
  const out = new Array(len);
  let i = 0;
  for (const chunk of chunks) {
    for (const item of chunk) out[i++] = item;
  }
  budget.trace?.copied(location, len);
  return out;
}

export function vecSlice(budget, v, first, next, declarationId, location) {
  // Clamp before narrowing arbitrary-precision indices to JS numbers.
  const clamp = i => i <= 0n ? 0 : i >= v.length ? v.length : Number(i);
  const start = clamp(first), end = clamp(next);
  preflightVecLen(budget, Math.max(0, end - start), declarationId, location);
  const out = v.slice(start, end);
  budget.trace?.copied(location, out.length);
  return out;
}

export function vecMap(budget, v, fn, declarationId, location) {
  if (v.length > budget.maxVectorLength) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "vector length limit exceeded");
  }
  chargeFuel(budget, 1, declarationId, location);
  budget.trace?.vector(v.length);
  const out = new Array(v.length);
  for (let i = 0; i < v.length; i++) {
    chargeFuel(budget, 1, declarationId, location);
    out[i] = fn(budget, v[i]);
  }
  return out;
}

// Private builder: at most one output per input. No intermediate Vec escapes.
function select(budget, v, fn, transform, declarationId, location) {
  if (v.length > budget.maxVectorLength) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "vector length limit exceeded");
  }
  chargeFuel(budget, 1, declarationId, location);
  const out = [];
  for (const item of v) {
    chargeFuel(budget, 1, declarationId, location);
    const result = fn(budget, item);
    if (transform ? result.tag === "Some" : result) {
      chargeFuel(budget, 1, declarationId, location);
      out.push(transform ? result.value : item);
    }
  }
  budget.trace?.vector(out.length);
  return out;
}

export function vecFilter(budget, v, fn, declarationId, location) {
  return select(budget, v, fn, false, declarationId, location);
}

export function vecFilterMap(budget, v, fn, declarationId, location) {
  return select(budget, v, fn, true, declarationId, location);
}

// Same private output builder, bounds and per-element charge as map.
export function vecScan(budget, fn, init, v, declarationId, location) {
  let acc = init;
  return vecMap(budget, v, (b, item) => {
    acc = fn(b, acc, item);
    return acc;
  }, declarationId, location);
}

export function vecFold(budget, fn, init, v, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  let acc = init;
  for (let i = 0; i < v.length; i++) {
    chargeFuel(budget, 1, declarationId, location);
    acc = fn(budget, acc, v[i]);
  }
  return acc;
}

export function intAbs(budget, n, declarationId, location) {
  chargeFuel(budget, 1 + Math.ceil(bitLength(n) / 64), declarationId, location);
  return absBigInt(n);
}

export function intMin(budget, a, b, declarationId, location) {
  return intCmp(budget, "<", a, b, declarationId, location) ? a : b;
}

export function intMax(budget, a, b, declarationId, location) {
  return intCmp(budget, ">", a, b, declarationId, location) ? a : b;
}

export function intSqrt(budget, n, declarationId, location) {
  const bits = bitLength(n);
  chargeFuel(budget, 1 + Math.ceil(bits / 64), declarationId, location);
  if (n < 0n) return { tag: "None" };
  if (n < 2n) return { tag: "Some", value: n };
  // Integer Newton iteration from an upper bound. Stop before an upward step.
  let x = 1n << BigInt(Math.ceil(bits / 2));
  for (;;) {
    chargeFuel(budget, 1 + Math.ceil(bits * bits / 4096), declarationId, location);
    const next = (x + n / x) >> 1n;
    if (next >= x) return { tag: "Some", value: x };
    x = next;
  }
}

export function intAdd(budget, a, b, declarationId, location) {
  const bound = Math.max(bitLength(a), bitLength(b)) + 1;
  if (bound > budget.maxIntBits) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil(bound / 64), declarationId, location);
  const res = a + b;
  checkIntPreflight(budget, res, declarationId, location);
  return res;
}

export function intSub(budget, a, b, declarationId, location) {
  const bound = Math.max(bitLength(a), bitLength(b)) + 1;
  if (bound > budget.maxIntBits) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil(bound / 64), declarationId, location);
  const res = a - b;
  checkIntPreflight(budget, res, declarationId, location);
  return res;
}

export function intNeg(budget, a, declarationId, location) {
  const bits = bitLength(a);
  if (bits > budget.maxIntBits) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil(bits / 64), declarationId, location);
  return -a;
}

export function intMul(budget, a, b, declarationId, location) {
  const lb = bitLength(a);
  const rb = bitLength(b);
  const bound = lb + rb;
  if (a !== 0n && b !== 0n && bound > budget.maxIntBits) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil((lb * rb) / 4096), declarationId, location);
  const res = a * b;
  checkIntPreflight(budget, res, declarationId, location);
  return res;
}

export function intDiv(budget, a, b, declarationId, location) {
  if (b === 0n) {
    chargeFuel(budget, 1, declarationId, location);
    return { tag: "None" };
  }
  const lb = bitLength(a);
  const rb = bitLength(b);
  if (lb > budget.maxIntBits) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil((lb * rb) / 4096), declarationId, location);
  const res = a / b;
  checkIntPreflight(budget, res, declarationId, location);
  return { tag: "Some", value: res };
}

export function intRem(budget, a, b, declarationId, location) {
  if (b === 0n) {
    chargeFuel(budget, 1, declarationId, location);
    return { tag: "None" };
  }
  const lb = bitLength(a);
  const rb = bitLength(b);
  if (Math.min(lb, rb) > budget.maxIntBits) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil((lb * rb) / 4096), declarationId, location);
  const res = a % b;
  checkIntPreflight(budget, res, declarationId, location);
  return { tag: "Some", value: res };
}

export function intCmp(budget, op, a, b, declarationId, location) {
  const bits = Math.max(bitLength(a), bitLength(b));
  chargeFuel(budget, 1 + Math.ceil(bits / 64), declarationId, location);
  switch (op) {
    case "<": return a < b;
    case "<=": return a <= b;
    case ">": return a > b;
    case ">=": return a >= b;
    case "=": return a === b;
    case "!=": return a !== b;
    default:
      throw new SlopFailure("RuntimeFailure", "X_INVARIANT", declarationId, location, "unknown comparator");
  }
}

export function boolEq(budget, op, a, b, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  return op === "=" ? a === b : a !== b;
}

export function strEq(budget, op, a, b, declarationId, location) {
  chargeFuel(budget, 1 + Math.min(a.scalars, b.scalars), declarationId, location);
  const eq = a.scalars === b.scalars && a.value === b.value;
  return op === "=" ? eq : !eq;
}

function deepEq(budget, schema, a, b, declarationId, location) {
  switch (schema.kind) {
    case "Int":
      return intCmp(budget, "=", a, b, declarationId, location);
    case "Bool":
      chargeFuel(budget, 1, declarationId, location);
      return a === b;
    case "String":
      return strEq(budget, "=", a, b, declarationId, location);
    case "Unit":
      chargeFuel(budget, 1, declarationId, location);
      return true;
    case "ForeignError":
      chargeFuel(budget, 1, declarationId, location);
      return a.tag === b.tag;
    case "Vec": {
      chargeFuel(budget, 1, declarationId, location);
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!deepEq(budget, schema.element, a[i], b[i], declarationId, location)) return false;
      }
      return true;
    }
    case "Option": {
      chargeFuel(budget, 1, declarationId, location);
      if (a.tag !== b.tag) return false;
      if (a.tag === "Some") {
        return deepEq(budget, schema.inner, a.value, b.value, declarationId, location);
      }
      return true;
    }
    case "Result": {
      chargeFuel(budget, 1, declarationId, location);
      if (a.tag !== b.tag) return false;
      if (a.tag === "Ok") {
        return deepEq(budget, schema.ok, a.value, b.value, declarationId, location);
      }
      return deepEq(budget, schema.err, a.error, b.error, declarationId, location);
    }
    case "Record": {
      chargeFuel(budget, 1, declarationId, location);
      for (let i = 0; i < schema.fields.length; i++) {
        const fname = schema.fields[i][0];
        const fschema = schema.fields[i][1];
        if (!deepEq(budget, fschema, a[fname], b[fname], declarationId, location)) return false;
      }
      return true;
    }
    case "Enum": {
      chargeFuel(budget, 1, declarationId, location);
      if (a.tag !== b.tag) return false;
      const payloadSchema = schema.cases[a.tag];
      if (payloadSchema === null) return true;
      return deepEq(budget, payloadSchema, a.value, b.value, declarationId, location);
    }
    default:
      throw invariantFail(declarationId, location, "unsupported equality schema kind");
  }
}

export function structEq(budget, schema, op, a, b, declarationId, location) {
  const eq = deepEq(budget, schema, a, b, declarationId, location);
  return op === "=" ? eq : !eq;
}

export function strLen(budget, s, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  return BigInt(s.scalars);
}

export function strUtf8Len(budget, s, declarationId, location) {
  chargeFuel(budget, 1 + s.scalars, declarationId, location);
  // Validated scalar sequences: count bytes without allocating a byte array.
  let bytes = 0;
  for (const ch of s.value) {
    const cp = ch.codePointAt(0);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  const n = BigInt(bytes);
  checkIntPreflight(budget, n, declarationId, location);
  return n;
}

export function strAppend(budget, a, b, declarationId, location) {
  const total = a.scalars + b.scalars;
  if (total > budget.maxStringScalars) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
  }
  chargeFuel(budget, 1 + total, declarationId, location);
  return makeStr(a.value + b.value, total, budget);
}

// Lossless partition: each delimiter scalar and each intervening nonempty run.
export function strSegments(budget, text, delimiters, declarationId, location) {
  chargeFuel(budget, 1 + text.scalars + delimiters.scalars, declarationId, location);
  const cuts = new Set(delimiters.value);
  const parts = [];
  function emit(piece, scalars) {
    if (parts.length >= budget.maxVectorLength) {
      throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "vector length limit exceeded");
    }
    chargeFuel(budget, 1, declarationId, location);
    parts.push(makeStr(piece, scalars, budget));
  }
  let start = 0, offset = 0, run = 0;
  for (const ch of text.value) {
    if (cuts.has(ch)) {
      if (run) emit(text.value.slice(start, offset), run);
      emit(ch, 1);
      start = offset + ch.length;
      run = 0;
    } else run++;
    offset += ch.length;
  }
  if (run) emit(text.value.slice(start), run);
  budget.trace?.vector(parts.length);
  return parts;
}

export function strSplit(budget, text, separator, declarationId, location) {
  chargeFuel(budget, 1 + text.scalars + separator.scalars, declarationId, location);
  if (!separator.scalars) {
    preflightVecLen(budget, text.scalars, declarationId, location);
    return Array.from(text.value, ch => makeStr(ch, 1, budget));
  }
  // One extra field detects overflow without materialising the rest.
  const parts = text.value.split(separator.value, budget.maxVectorLength + 1);
  preflightVecLen(budget, parts.length, declarationId, location);
  return parts.map(part => makeStr(part, Array.from(part).length, budget));
}

export function strJoin(budget, parts, separator, declarationId, location) {
  chargeFuel(budget, 1 + parts.length, declarationId, location);
  let total = Math.max(0, parts.length - 1) * separator.scalars;
  for (const part of parts) total += part.scalars;
  if (total > budget.maxStringScalars) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
  }
  chargeFuel(budget, total, declarationId, location);
  return makeStr(parts.map(part => part.value).join(separator.value), total, budget);
}

export function intToString(budget, n, declarationId, location) {
  const bits = bitLength(n);
  // 0.30103 > log10(2). Only compute the exact cutoff if the bound might not fit.
  const bound = Math.ceil(bits * 0.30103) + (n < 0n ? 1 : 0);
  chargeFuel(budget, 1 + Math.ceil(bits * bits / 4096) + bound, declarationId, location);
  const digits = budget.maxStringScalars - (n < 0n ? 1 : 0);
  if (bound > budget.maxStringScalars && absBigInt(n) >= 10n ** BigInt(digits)) {
    throw new SlopFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
  }
  const text = n.toString(10);
  return makeStr(text, text.length, budget);
}

export function defineFacadeEntry(target, name, fn) {
  Object.defineProperty(target, name, {
    value: fn,
    enumerable: true,
    writable: false,
    configurable: false,
  });
}
`;
}

export function generateRuntimeDts(): string {
  return `export type SlopFailureCategory =
  | "BoundaryFailure"
  | "ContractFailure"
  | "ResourceFailure"
  | "RuntimeFailure";

export type SlopFailureCode =
  | "B_ARITY"
  | "B_TYPE"
  | "C_REQUIRES"
  | "C_ENSURES"
  | "R_FUEL"
  | "R_DEPTH"
  | "R_SIZE"
  | "X_INVARIANT";

export interface SlopLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export type SlopUnit = { readonly tag: "Unit" };
export type SlopOption<T> = { readonly tag: "None" } | { readonly tag: "Some"; readonly value: T };
export type SlopResult<T, E> = { readonly tag: "Ok"; readonly value: T } | { readonly tag: "Err"; readonly error: E };
export type SlopForeignError = { readonly tag: "Rejected" } | { readonly tag: "InvalidOutput" };

export declare class SlopFailure extends Error {
  readonly category: SlopFailureCategory;
  readonly code: SlopFailureCode;
  readonly declarationId: string | null;
  readonly location: SlopLocation | null;
}
`;
}
