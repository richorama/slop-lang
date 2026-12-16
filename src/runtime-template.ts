export function generateRuntimeMjs(): string {
  return `// Graft Stage 1 standalone ES module runtime (no compiler dependency).

export class GraftFailure extends Error {
  constructor(category, code, declarationId, location, detail) {
    const msg = category + " [" + code + "]: " + detail;
    super(msg);
    this.name = "GraftFailure";
    this.category = category;
    this.code = code;
    this.declarationId = declarationId ?? null;
    this.location = location ?? null;
  }
}

export function createBudget(profile) {
  const maxIntBits = profile.maxIntBits;
  return {
    fuelRemaining: profile.maxFuel,
    callDepth: 0,
    maxCallDepth: profile.maxCallDepth,
    maxIntBits,
    intLimit: 1n << BigInt(maxIntBits),
    maxStringScalars: profile.maxStringScalars,
  };
}

export function chargeFuel(budget, ticks, declarationId, location) {
  budget.fuelRemaining -= ticks;
  if (budget.fuelRemaining < 0) {
    throw new GraftFailure("ResourceFailure", "R_FUEL", declarationId, location, "fuel budget exhausted");
  }
}

export function enterCall(budget, declarationId, location) {
  budget.callDepth += 1;
  if (budget.callDepth > budget.maxCallDepth) {
    budget.callDepth -= 1;
    throw new GraftFailure("ResourceFailure", "R_DEPTH", declarationId, location, "call depth limit exceeded");
  }
  chargeFuel(budget, 1, declarationId, location);
}

export function exitCall(budget) {
  budget.callDepth -= 1;
}

export function checkArity(actual, expected, declarationId, location) {
  if (actual !== expected) {
    throw new GraftFailure(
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
  return new GraftFailure("ContractFailure", code, declarationId, location, detail);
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
    throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
}

export function validateIntInput(budget, val, declarationId, location) {
  if (typeof val !== "bigint") {
    throw new GraftFailure("BoundaryFailure", "B_TYPE", declarationId, location, "expected bigint for Int");
  }
  chargeFuel(budget, 1, declarationId, location);
  checkIntPreflight(budget, val, declarationId, location);
  const bits = bitLength(val);
  chargeFuel(budget, Math.ceil(bits / 64), declarationId, location);
  return val;
}

export function validateBoolInput(budget, val, declarationId, location) {
  if (typeof val !== "boolean") {
    throw new GraftFailure("BoundaryFailure", "B_TYPE", declarationId, location, "expected boolean for Bool");
  }
  chargeFuel(budget, 1, declarationId, location);
  return val;
}

export function validateStringInput(budget, val, declarationId, location) {
  if (typeof val !== "string") {
    throw new GraftFailure("BoundaryFailure", "B_TYPE", declarationId, location, "expected string for String");
  }
  if (val.length > budget.maxStringScalars * 2) {
    throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
  }
  let scalars = 0;
  for (let i = 0; i < val.length; i++) {
    const cu = val.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      if (i + 1 >= val.length) {
        throw new GraftFailure("BoundaryFailure", "B_TYPE", declarationId, location, "string contains unpaired surrogate");
      }
      const next = val.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        throw new GraftFailure("BoundaryFailure", "B_TYPE", declarationId, location, "string contains unpaired surrogate");
      }
      i += 1;
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      throw new GraftFailure("BoundaryFailure", "B_TYPE", declarationId, location, "string contains unpaired surrogate");
    }
    scalars += 1;
    if (scalars > budget.maxStringScalars) {
      throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
    }
    chargeFuel(budget, 1, declarationId, location);
  }
  chargeFuel(budget, 1, declarationId, location);
  return { value: val, scalars };
}

export function makeStr(value, scalars) {
  return { value, scalars };
}

export function unwrapStr(s) {
  return s.value;
}

export function intAdd(budget, a, b, declarationId, location) {
  const bound = Math.max(bitLength(a), bitLength(b)) + 1;
  if (bound > budget.maxIntBits) {
    throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil(bound / 64), declarationId, location);
  const res = a + b;
  checkIntPreflight(budget, res, declarationId, location);
  return res;
}

export function intSub(budget, a, b, declarationId, location) {
  const bound = Math.max(bitLength(a), bitLength(b)) + 1;
  if (bound > budget.maxIntBits) {
    throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil(bound / 64), declarationId, location);
  const res = a - b;
  checkIntPreflight(budget, res, declarationId, location);
  return res;
}

export function intNeg(budget, a, declarationId, location) {
  const bits = bitLength(a);
  if (bits > budget.maxIntBits) {
    throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil(bits / 64), declarationId, location);
  return -a;
}

export function intMul(budget, a, b, declarationId, location) {
  const lb = bitLength(a);
  const rb = bitLength(b);
  const bound = lb + rb;
  if (a !== 0n && b !== 0n && bound > budget.maxIntBits) {
    throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "integer bit-length limit exceeded");
  }
  chargeFuel(budget, 1 + Math.ceil((lb * rb) / 4096), declarationId, location);
  const res = a * b;
  checkIntPreflight(budget, res, declarationId, location);
  return res;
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
      throw new GraftFailure("RuntimeFailure", "X_INVARIANT", declarationId, location, "unknown comparator");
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

export function strLen(budget, s, declarationId, location) {
  chargeFuel(budget, 1, declarationId, location);
  return BigInt(s.scalars);
}

export function strAppend(budget, a, b, declarationId, location) {
  const total = a.scalars + b.scalars;
  if (total > budget.maxStringScalars) {
    throw new GraftFailure("ResourceFailure", "R_SIZE", declarationId, location, "string scalar limit exceeded");
  }
  chargeFuel(budget, 1 + total, declarationId, location);
  return { value: a.value + b.value, scalars: total };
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
  return `export type GraftFailureCategory =
  | "BoundaryFailure"
  | "ContractFailure"
  | "ResourceFailure"
  | "RuntimeFailure";

export type GraftFailureCode =
  | "B_ARITY"
  | "B_TYPE"
  | "C_REQUIRES"
  | "C_ENSURES"
  | "R_FUEL"
  | "R_DEPTH"
  | "R_SIZE"
  | "X_INVARIANT";

export interface GraftLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export declare class GraftFailure extends Error {
  readonly category: GraftFailureCategory;
  readonly code: GraftFailureCode;
  readonly declarationId: string | null;
  readonly location: GraftLocation | null;
}
`;
}
