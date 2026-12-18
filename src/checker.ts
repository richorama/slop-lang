import type {
  ChangeCst,
  DefnDeclCst,
  EnumDeclCst,
  ExampleDeclCst,
  ExprCst,
  ModuleCst,
  PatternCst,
  RecordDeclCst,
  TypeCst,
} from "./cst.js";
import { makeDiagnostic, type ByteSpan, type Diagnostic } from "./diagnostics.js";
import {
  PRIMITIVES,
  T_BOOL,
  T_FOREIGN_ERROR,
  T_INT,
  T_STRING,
  T_UNIT,
  formatType,
  typeKey,
  type EnumCaseIr,
  type EnumIr,
  type ExampleIr,
  type ExprIr,
  type FieldInitIr,
  type FnType,
  type FunctionIr,
  type SlopType,
  type ImportSymbolIr,
  type MatchArmIr,
  type ModuleIr,
  type ParamIr,
  type PatternIr,
  type PrimitiveOp,
  type RecordFieldIr,
  type RecordIr,
} from "./ir.js";
import { DEFAULT_PROFILE, type BuildProfile } from "./profile.js";

export interface CheckResult {
  changeProbes?: { guard?: FunctionIr; predicate?: FunctionIr }[];
  ir: ModuleIr | null;
  diagnostics: Diagnostic[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const ALL_PRIMITIVES = new Set<string>(PRIMITIVES);
const CONTRACT_FORBIDDEN_PRIMITIVES = new Set<string>(["map", "filter", "filter-map", "fold", "vec-scan"]);

const BUILTIN_CTORS = new Set<string>([
  "Some",
  "None",
  "Ok",
  "Err",
  "ForeignError.Rejected",
  "ForeignError.InvalidOutput",
]);

const BUILTIN_TYPES = new Set<string>([
  "Int",
  "Bool",
  "String",
  "Unit",
  "ForeignError",
  "Vec",
  "Option",
  "Result",
  "Fn",
  "Cap",
]);

const RESERVED_BINDERS = new Set<string>([
  "module",
  "use",
  "export",
  "defn",
  "record",
  "enum",
  "defadapter",
  "operation",
  "example",
  "requires",
  "ensures",
  "body",
  "let",
  "if",
  "cond",
  "match",
  "fn",
  "field",
  "with",
  "case",
  "else",
  "pure",
  "true",
  "false",
  "unit",
  "_",
  "result",
  ...BUILTIN_TYPES,
  ...ALL_PRIMITIVES,
  ...BUILTIN_CTORS,
]);

// --- Internal inference types (monotypes + local unification variables) ---

type InfType =
  | { kind: "Int" }
  | { kind: "Bool" }
  | { kind: "String" }
  | { kind: "Unit" }
  | { kind: "ForeignError" }
  | { kind: "Vec"; element: InfType }
  | { kind: "Option"; element: InfType }
  | { kind: "Result"; ok: InfType; err: InfType }
  | { kind: "Fn"; params: InfType[]; returnType: InfType }
  | { kind: "Record"; moduleName: string; name: string }
  | { kind: "Enum"; moduleName: string; name: string }
  | { kind: "Var"; id: number };

class TypeUnifier {
  private nextId = 1;
  private bindings = new Map<number, InfType>();

  fresh(): InfType {
    return { kind: "Var", id: this.nextId++ };
  }

  prune(t: InfType): InfType {
    if (t.kind === "Var") {
      const bound = this.bindings.get(t.id);
      if (bound) {
        const p = this.prune(bound);
        this.bindings.set(t.id, p);
        return p;
      }
    }
    return t;
  }

  private occurs(varId: number, t: InfType): boolean {
    const p = this.prune(t);
    switch (p.kind) {
      case "Var":
        return p.id === varId;
      case "Int":
      case "Bool":
      case "String":
      case "Unit":
      case "ForeignError":
      case "Record":
      case "Enum":
        return false;
      case "Vec":
      case "Option":
        return this.occurs(varId, p.element);
      case "Result":
        return this.occurs(varId, p.ok) || this.occurs(varId, p.err);
      case "Fn":
        return p.params.some((x) => this.occurs(varId, x)) || this.occurs(varId, p.returnType);
    }
  }

  unify(a: InfType, b: InfType): boolean {
    const pa = this.prune(a);
    const pb = this.prune(b);
    if (pa.kind === "Var" && pb.kind === "Var" && pa.id === pb.id) return true;
    if (pa.kind === "Var") {
      if (this.occurs(pa.id, pb)) return false;
      this.bindings.set(pa.id, pb);
      return true;
    }
    if (pb.kind === "Var") {
      if (this.occurs(pb.id, pa)) return false;
      this.bindings.set(pb.id, pa);
      return true;
    }
    if (pa.kind !== pb.kind) return false;
    switch (pa.kind) {
      case "Int":
      case "Bool":
      case "String":
      case "Unit":
      case "ForeignError":
        return true;
      case "Vec":
        return this.unify(pa.element, (pb as Extract<InfType, { kind: "Vec" }>).element);
      case "Option":
        return this.unify(pa.element, (pb as Extract<InfType, { kind: "Option" }>).element);
      case "Result": {
        const br = pb as Extract<InfType, { kind: "Result" }>;
        return this.unify(pa.ok, br.ok) && this.unify(pa.err, br.err);
      }
      case "Fn": {
        const bf = pb as Extract<InfType, { kind: "Fn" }>;
        if (pa.params.length !== bf.params.length) return false;
        for (let i = 0; i < pa.params.length; i++) {
          if (!this.unify(pa.params[i]!, bf.params[i]!)) return false;
        }
        return this.unify(pa.returnType, bf.returnType);
      }
      case "Record": {
        const br = pb as Extract<InfType, { kind: "Record" }>;
        return pa.moduleName === br.moduleName && pa.name === br.name;
      }
      case "Enum": {
        const be = pb as Extract<InfType, { kind: "Enum" }>;
        return pa.moduleName === be.moduleName && pa.name === be.name;
      }
    }
  }

  zonk(t: InfType): SlopType | null {
    const p = this.prune(t);
    switch (p.kind) {
      case "Var":
        return null;
      case "Int":
        return T_INT;
      case "Bool":
        return T_BOOL;
      case "String":
        return T_STRING;
      case "Unit":
        return T_UNIT;
      case "ForeignError":
        return T_FOREIGN_ERROR;
      case "Record":
        return { kind: "Record", moduleName: p.moduleName, name: p.name };
      case "Enum":
        return { kind: "Enum", moduleName: p.moduleName, name: p.name };
      case "Vec": {
        const el = this.zonk(p.element);
        return el ? { kind: "Vec", element: el } : null;
      }
      case "Option": {
        const el = this.zonk(p.element);
        return el ? { kind: "Option", element: el } : null;
      }
      case "Result": {
        const ok = this.zonk(p.ok);
        const err = this.zonk(p.err);
        return ok && err ? { kind: "Result", ok, err } : null;
      }
      case "Fn": {
        const params: SlopType[] = [];
        for (const pt of p.params) {
          const z = this.zonk(pt);
          if (!z) return null;
          params.push(z);
        }
        const ret = this.zonk(p.returnType);
        return ret ? { kind: "Fn", params, returnType: ret } : null;
      }
    }
  }

  format(t: InfType): string {
    const p = this.prune(t);
    switch (p.kind) {
      case "Var":
        return `?t${p.id}`;
      case "Int":
      case "Bool":
      case "String":
      case "Unit":
      case "ForeignError":
        return p.kind;
      case "Vec":
        return `Vec<${this.format(p.element)}>`;
      case "Option":
        return `Option<${this.format(p.element)}>`;
      case "Result":
        return `Result<${this.format(p.ok)}, ${this.format(p.err)}>`;
      case "Fn":
        return `Fn<[${p.params.map((x) => this.format(x)).join(", ")}], ${this.format(p.returnType)}>`;
      case "Record":
      case "Enum":
        return p.name;
    }
  }
}

// --- Pattern exhaustiveness & reachability (Maranget usefulness) ---

type CovPat = { kind: "Wild" } | { kind: "Ctor"; tag: string; payload?: CovPat };

interface CtorSpec {
  tag: string;
  hasPayload: boolean;
  payloadType?: SlopType;
}

function ctorsOf(t: SlopType, typeRegistry: Record<string, RecordIr | EnumIr>): CtorSpec[] | null {
  switch (t.kind) {
    case "Bool":
      return [
        { tag: "true", hasPayload: false },
        { tag: "false", hasPayload: false },
      ];
    case "Option":
      return [
        { tag: "None", hasPayload: false },
        { tag: "Some", hasPayload: true, payloadType: t.element },
      ];
    case "Result":
      return [
        { tag: "Ok", hasPayload: true, payloadType: t.ok },
        { tag: "Err", hasPayload: true, payloadType: t.err },
      ];
    case "ForeignError":
      return [
        { tag: "Rejected", hasPayload: false },
        { tag: "InvalidOutput", hasPayload: false },
      ];
    case "Enum": {
      const def = typeRegistry[typeKey(t.moduleName, t.name)];
      if (!def || def.kind !== "EnumDecl") return null;
      return def.cases.map((c) => ({
        tag: c.name,
        hasPayload: c.payloadType !== undefined,
        payloadType: c.payloadType,
      }));
    }
    default:
      return null;
  }
}

function specializeMatrix(matrix: CovPat[][], ctor: CtorSpec): CovPat[][] {
  const out: CovPat[][] = [];
  for (const row of matrix) {
    const p0 = row[0]!;
    const rest = row.slice(1);
    if (p0.kind === "Wild") {
      out.push(ctor.hasPayload ? [{ kind: "Wild" }, ...rest] : rest);
    } else if (p0.tag === ctor.tag) {
      out.push(ctor.hasPayload ? [p0.payload ?? { kind: "Wild" }, ...rest] : rest);
    }
  }
  return out;
}

function defaultMatrix(matrix: CovPat[][]): CovPat[][] {
  const out: CovPat[][] = [];
  for (const row of matrix) {
    if (row[0]!.kind === "Wild") {
      out.push(row.slice(1));
    }
  }
  return out;
}

function isUseful(
  matrix: CovPat[][],
  row: CovPat[],
  types: SlopType[],
  typeRegistry: Record<string, RecordIr | EnumIr>,
): boolean {
  if (types.length === 0) {
    return matrix.length === 0;
  }
  const t0 = types[0]!;
  const restTypes = types.slice(1);
  const q0 = row[0]!;
  const qRest = row.slice(1);

  if (q0.kind === "Ctor") {
    const ctors = ctorsOf(t0, typeRegistry);
    const ctor = ctors?.find((c) => c.tag === q0.tag);
    if (!ctor) return true;
    const specM = specializeMatrix(matrix, ctor);
    const nextRow = ctor.hasPayload ? [q0.payload ?? { kind: "Wild" }, ...qRest] : qRest;
    const nextTypes = ctor.hasPayload ? [ctor.payloadType!, ...restTypes] : restTypes;
    return isUseful(specM, nextRow, nextTypes, typeRegistry);
  }

  const ctors = ctorsOf(t0, typeRegistry);
  if (ctors !== null) {
    for (const ctor of ctors) {
      const specM = specializeMatrix(matrix, ctor);
      const nextRow = ctor.hasPayload ? [{ kind: "Wild" } as CovPat, ...qRest] : qRest;
      const nextTypes = ctor.hasPayload ? [ctor.payloadType!, ...restTypes] : restTypes;
      if (isUseful(specM, nextRow, nextTypes, typeRegistry)) {
        return true;
      }
    }
    return false;
  }

  return isUseful(defaultMatrix(matrix), qRest, restTypes, typeRegistry);
}

function findMissingWitness(
  matrix: CovPat[][],
  types: SlopType[],
  typeRegistry: Record<string, RecordIr | EnumIr>,
): string | null {
  if (types.length === 0) {
    return matrix.length === 0 ? "" : null;
  }
  const t0 = types[0]!;
  const restTypes = types.slice(1);
  const ctors = ctorsOf(t0, typeRegistry);
  if (ctors !== null) {
    for (const ctor of ctors) {
      const specM = specializeMatrix(matrix, ctor);
      if (ctor.hasPayload) {
        const sub = findMissingWitness(specM, [ctor.payloadType!, ...restTypes], typeRegistry);
        if (sub !== null) {
          const label = t0.kind === "Enum" ? `${t0.name}.${ctor.tag}` : ctor.tag;
          const wrapped = sub.includes(" ") ? `(${sub})` : sub;
          return `${label} ${wrapped}`;
        }
      } else {
        const sub = findMissingWitness(specM, restTypes, typeRegistry);
        if (sub !== null) {
          if (t0.kind === "Enum") return `${t0.name}.${ctor.tag}`;
          if (t0.kind === "ForeignError") return `ForeignError.${ctor.tag}`;
          return ctor.tag;
        }
      }
    }
    return null;
  }
  const sub = findMissingWitness(defaultMatrix(matrix), restTypes, typeRegistry);
  return sub !== null ? "_" : null;
}

function toCovPat(pat: PatternIr): CovPat {
  switch (pat.kind) {
    case "WildcardPat":
    case "BindPat":
      return { kind: "Wild" };
    case "BoolPat":
      return { kind: "Ctor", tag: pat.value ? "true" : "false" };
    case "CtorPat":
      return {
        kind: "Ctor",
        tag: pat.caseName,
        payload: pat.payload ? toCovPat(pat.payload) : undefined,
      };
  }
}

// --- Module declaration entries ---

type DeclEntry =
  | { kind: "Record"; local: boolean; moduleName: string; name: string; exported: boolean; ownerId?: string; span: ByteSpan }
  | { kind: "Enum"; local: boolean; moduleName: string; name: string; exported: boolean; ownerId?: string; span: ByteSpan }
  | {
      kind: "Function";
      local: boolean;
      moduleName: string;
      fnId: number;
      name: string;
      exported: boolean;
      ownerId?: string;
      params: Array<{ name: string; type: SlopType; span: ByteSpan }>;
      returnType: SlopType;
      span: ByteSpan;
    };

// A unique single insertion, deletion, replacement or adjacent transposition.
// Don't guess between similar names or spend unbounded time on suggestions.
function hint(name: string, candidates: Iterable<string>): string {
  if (name.length < 3 || name.length > 128) return "";
  let found: string | undefined, count = 0;
  for (const candidate of candidates) {
    if (++count > 512) return "";
    if (Math.abs(candidate.length - name.length) > 1 || candidate === name) continue;
    const [a, b] = name.length <= candidate.length ? [name, candidate] : [candidate, name];
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    const close = a.length !== b.length ? a.slice(i) === b.slice(i + 1)
      : a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
    if (!close) continue;
    if (found) return "";
    found = candidate;
  }
  return found ? `. Did you mean '${found}'?` : "";
}

interface LocalBinding {
  varId: number;
  name: string;
  type: SlopType;
  span: ByteSpan;
  used: boolean;
  isParam: boolean;
}

export function checkModule(
  cst: ModuleCst,
  profile: BuildProfile = DEFAULT_PROFILE,
  externalModules?: Map<string, ModuleIr>,
  change?: ChangeCst,
): CheckResult {
  const diagnostics: Diagnostic[] = [];
  const moduleName = cst.moduleDecl.name;

  const decls = new Map<string, DeclEntry>();
  const typeRegistry: Record<string, RecordIr | EnumIr> = {};
  const seenIds = new Map<string, { name: string; span: ByteSpan }>();
  const imports: ImportSymbolIr[] = [];

  const err = (
    code: Diagnostic["code"],
    message: string,
    span?: ByteSpan,
    ownerId?: string,
    related?: Diagnostic["related"],
  ) => {
    diagnostics.push(makeDiagnostic({ code, severity: "error", message, span, ownerId, related }));
  };

  const warn = (code: Diagnostic["code"], message: string, span?: ByteSpan, ownerId?: string) => {
    diagnostics.push(makeDiagnostic({ code, severity: "warning", message, span, ownerId }));
  };

  if (moduleName === "slop-runtime") {
    err("E_NAME", "Module 'slop-runtime' conflicts with the shared runtime", cst.moduleDecl.nameToken.span);
  }

  // --- Pass 0: Resolve `use` imports ---
  for (const useDecl of cst.uses) {
    const extMod = externalModules?.get(useDecl.moduleName);
    if (!extMod) {
      err(
        "E_NAME",
        `Unknown module '${useDecl.moduleName}' in 'use' (single-file mode or missing from slop.json)`,
        useDecl.moduleToken.span,
      );
      continue;
    }
    for (const [k, def] of Object.entries(extMod.typeRegistry)) {
      if (!typeRegistry[k]) typeRegistry[k] = def;
    }
    const extExportSet = new Set(extMod.exports);
    for (let i = 0; i < useDecl.names.length; i++) {
      const symName = useDecl.names[i]!;
      const symSpan = useDecl.nameTokens[i]!.span;
      if (!extExportSet.has(symName)) {
        err("E_NAME", `Module '${useDecl.moduleName}' does not export '${symName}'${hint(symName, extExportSet)}`, symSpan);
        continue;
      }
      const existing = decls.get(symName);
      if (existing) {
        err("E_NAME", `Duplicate imported/declared name '${symName}'`, symSpan, undefined, [
          { message: "First introduced here", span: existing.span },
        ]);
        continue;
      }
      const extRec = extMod.records.find((r) => r.name === symName);
      if (extRec) {
        decls.set(symName, {
          kind: "Record",
          local: false,
          moduleName: extMod.moduleName,
          name: extRec.name,
          exported: true,
          ownerId: extRec.ownerId,
          span: symSpan,
        });
        imports.push({ kind: "Record", moduleName: extMod.moduleName, name: extRec.name });
        continue;
      }
      const extEnum = extMod.enums.find((e) => e.name === symName);
      if (extEnum) {
        decls.set(symName, {
          kind: "Enum",
          local: false,
          moduleName: extMod.moduleName,
          name: extEnum.name,
          exported: true,
          ownerId: extEnum.ownerId,
          span: symSpan,
        });
        imports.push({ kind: "Enum", moduleName: extMod.moduleName, name: extEnum.name });
        continue;
      }
      const extFn = extMod.functions.find((f) => f.name === symName);
      if (extFn) {
        decls.set(symName, {
          kind: "Function",
          local: false,
          moduleName: extMod.moduleName,
          fnId: extFn.fnId,
          name: extFn.name,
          exported: true,
          ownerId: extFn.ownerId,
          params: extFn.params.map((p) => ({ name: p.name, type: p.type, span: p.span })),
          returnType: extFn.returnType,
          span: symSpan,
        });
        imports.push({ kind: "Function", moduleName: extMod.moduleName, name: extFn.name });
      }
    }
  }

  // --- Pass 1A: Collect exports ---
  const exportedNames = new Map<string, ByteSpan>();
  for (const exp of cst.exports) {
    for (let i = 0; i < exp.names.length; i++) {
      const name = exp.names[i]!;
      const tokSpan = exp.nameTokens[i]!.span;
      const prev = exportedNames.get(name);
      if (prev) {
        err("E_NAME", `Duplicate export '${name}'`, tokSpan, undefined, [
          { message: "First exported here", span: prev },
        ]);
      } else {
        exportedNames.set(name, tokSpan);
      }
    }
  }

  // --- Pass 1B: Register all local declaration names & UUIDs ---
  const recordCsts: RecordDeclCst[] = [];
  const enumCsts: EnumDeclCst[] = [];
  const defnCsts: DefnDeclCst[] = [];
  const exampleCsts: ExampleDeclCst[] = [];
  const seenExampleLabels = new Map<string, ByteSpan>();

  const registerId = (idClause: { value: string; valueToken: { span: ByteSpan } } | undefined, name: string) => {
    if (!idClause) return;
    if (!UUID_RE.test(idClause.value)) {
      err(
        "E_SYNTAX",
        `Invalid declaration id '${idClause.value}'; expected canonical lower-case 8-4-4-4-12 UUID`,
        idClause.valueToken.span,
      );
      return;
    }
    const prev = seenIds.get(idClause.value);
    if (prev) {
      err("E_DUPLICATE_ID", `Duplicate declaration id '${idClause.value}'`, idClause.valueToken.span, idClause.value, [
        { message: `First used by '${prev.name}' here`, span: prev.span },
      ]);
    } else {
      seenIds.set(idClause.value, { name, span: idClause.valueToken.span });
    }
  };

  let nextFnId = 0;
  for (const decl of cst.declarations) {
    if (decl.kind === "ExampleDecl") {
      const prev = seenExampleLabels.get(decl.label);
      if (prev) {
        err("E_NAME", `Duplicate example label "${decl.label}"`, decl.labelToken.span, undefined, [
          { message: "First declared here", span: prev },
        ]);
      } else {
        seenExampleLabels.set(decl.label, decl.labelToken.span);
      }
      exampleCsts.push(decl);
      continue;
    }

    const ownerId = decl.idClause?.value;
    if (RESERVED_BINDERS.has(decl.name)) {
      err("E_SCOPE", `Reserved name '${decl.name}' cannot be bound as a declaration`, decl.nameToken.span, ownerId);
    }
    const prev = decls.get(decl.name);
    if (prev) {
      err("E_NAME", `Duplicate declaration '${decl.name}'`, decl.nameToken.span, ownerId, [
        { message: "First declared here", span: prev.span },
      ]);
      continue;
    }
    registerId(decl.idClause, decl.name);

    const isExported = exportedNames.has(decl.name);
    if (decl.kind === "RecordDecl") {
      recordCsts.push(decl);
      decls.set(decl.name, {
        kind: "Record",
        local: true,
        moduleName,
        name: decl.name,
        exported: isExported,
        ownerId,
        span: decl.nameToken.span,
      });
    } else if (decl.kind === "EnumDecl") {
      enumCsts.push(decl);
      decls.set(decl.name, {
        kind: "Enum",
        local: true,
        moduleName,
        name: decl.name,
        exported: isExported,
        ownerId,
        span: decl.nameToken.span,
      });
    } else {
      defnCsts.push(decl);
      decls.set(decl.name, {
        kind: "Function",
        local: true,
        moduleName,
        fnId: nextFnId++,
        name: decl.name,
        exported: isExported,
        ownerId,
        params: [],
        returnType: T_UNIT,
        span: decl.nameToken.span,
      });
    }
  }

  for (const [expName, expSpan] of exportedNames) {
    const entry = decls.get(expName);
    if (!entry) {
      err("E_NAME", `Exported name '${expName}' is not declared in module '${moduleName}'`, expSpan);
    } else if (!entry.local) {
      err("E_NAME", `Cannot re-export imported name '${expName}'; exports must name local declarations`, expSpan);
    } else if (!entry.ownerId) {
      err("E_SYNTAX", `Exported declaration '${expName}' must have an 'id "UUID"' clause`, entry.span);
    }
  }

  // --- Type resolution ---
  const resolveType = (t: TypeCst, ownerId?: string): SlopType | null => {
    if (t.kind === "FnType") {
      const params: SlopType[] = [];
      for (const p of t.params) {
        const pt = resolveType(p, ownerId);
        if (!pt) return null;
        params.push(pt);
      }
      const ret = resolveType(t.returnType, ownerId);
      if (!ret) return null;
      return { kind: "Fn", params, returnType: ret };
    }

    if (t.name === "Cap") {
      err("E_UNSUPPORTED", "Type 'Cap' is not supported in Stage 2 (planned for Stage 3)", t.span, ownerId);
      return null;
    }
    if (t.name === "Int" || t.name === "Bool" || t.name === "String" || t.name === "Unit" || t.name === "ForeignError") {
      if (t.args.length > 0) {
        err("E_TYPE", `Type '${t.name}' does not take type arguments`, t.span, ownerId);
        return null;
      }
      return { kind: t.name };
    }
    if (t.name === "Vec") {
      if (t.args.length !== 1) {
        err("E_TYPE", `'Vec' expects exactly 1 type argument, got ${t.args.length}`, t.span, ownerId);
        return null;
      }
      const el = resolveType(t.args[0]!, ownerId);
      return el ? { kind: "Vec", element: el } : null;
    }
    if (t.name === "Option") {
      if (t.args.length !== 1) {
        err("E_TYPE", `'Option' expects exactly 1 type argument, got ${t.args.length}`, t.span, ownerId);
        return null;
      }
      const el = resolveType(t.args[0]!, ownerId);
      return el ? { kind: "Option", element: el } : null;
    }
    if (t.name === "Result") {
      if (t.args.length !== 2) {
        err("E_TYPE", `'Result' expects exactly 2 type arguments, got ${t.args.length}`, t.span, ownerId);
        return null;
      }
      const ok = resolveType(t.args[0]!, ownerId);
      const er = resolveType(t.args[1]!, ownerId);
      return ok && er ? { kind: "Result", ok, err: er } : null;
    }

    const entry = decls.get(t.name);
    if (entry && (entry.kind === "Record" || entry.kind === "Enum")) {
      if (t.args.length > 0) {
        err("E_TYPE", `User type '${t.name}' does not take type arguments`, t.span, ownerId);
        return null;
      }
      return entry.kind === "Record"
        ? { kind: "Record", moduleName: entry.moduleName, name: entry.name }
        : { kind: "Enum", moduleName: entry.moduleName, name: entry.name };
    }
    err("E_NAME", `Unknown type '${t.name}'`, t.span, ownerId);
    return null;
  };

  // --- Pass 1C: Resolve record fields, enum cases, and function signatures ---
  const irRecords: RecordIr[] = [];
  for (const rc of recordCsts) {
    const ownerId = rc.idClause?.value;
    const fields: RecordFieldIr[] = [];
    const seenFields = new Map<string, ByteSpan>();
    for (const f of rc.fields) {
      const prev = seenFields.get(f.name);
      if (prev) {
        err("E_NAME", `Duplicate field '${f.name}' in record '${rc.name}'`, f.nameToken.span, ownerId, [
          { message: "First declared here", span: prev },
        ]);
        continue;
      }
      seenFields.set(f.name, f.nameToken.span);
      const ft = resolveType(f.type, ownerId);
      if (ft) {
        fields.push({ name: f.name, type: ft, span: f.span });
      }
    }
    const recIr: RecordIr = {
      kind: "RecordDecl",
      moduleName,
      name: rc.name,
      exported: exportedNames.has(rc.name),
      ownerId,
      fields,
      span: rc.span,
    };
    irRecords.push(recIr);
    typeRegistry[typeKey(moduleName, rc.name)] = recIr;
  }

  const irEnums: EnumIr[] = [];
  for (const ec of enumCsts) {
    const ownerId = ec.idClause?.value;
    const cases: EnumCaseIr[] = [];
    const seenCases = new Map<string, ByteSpan>();
    for (const c of ec.cases) {
      const prev = seenCases.get(c.name);
      if (prev) {
        err("E_NAME", `Duplicate case '${c.name}' in enum '${ec.name}'`, c.nameToken.span, ownerId, [
          { message: "First declared here", span: prev },
        ]);
        continue;
      }
      seenCases.set(c.name, c.nameToken.span);
      if (c.payloadType) {
        const pt = resolveType(c.payloadType, ownerId);
        if (pt) cases.push({ name: c.name, payloadType: pt, span: c.span });
      } else {
        cases.push({ name: c.name, span: c.span });
      }
    }
    const enumIr: EnumIr = {
      kind: "EnumDecl",
      moduleName,
      name: ec.name,
      exported: exportedNames.has(ec.name),
      ownerId,
      cases,
      span: ec.span,
    };
    irEnums.push(enumIr);
    typeRegistry[typeKey(moduleName, ec.name)] = enumIr;
  }

  const validDefns: DefnDeclCst[] = [];
  for (const dc of defnCsts) {
    const entry = decls.get(dc.name);
    if (!entry || entry.kind !== "Function" || !entry.local) continue;
    const ownerId = dc.idClause?.value;
    const params: Array<{ name: string; type: SlopType; span: ByteSpan }> = [];
    for (const p of dc.params) {
      const pt = resolveType(p.type, ownerId);
      if (pt) params.push({ name: p.name, type: pt, span: p.span });
    }
    const ret = resolveType(dc.returnType, ownerId);
    if (ret && params.length === dc.params.length) {
      entry.params = params;
      entry.returnType = ret;
      validDefns.push(dc);
    }
  }

  // --- Pass 1D: Reject recursive user types ---
  const collectUserTypeRefs = (t: SlopType, out: Set<string>) => {
    switch (t.kind) {
      case "Record":
      case "Enum":
        if (t.moduleName === moduleName) out.add(t.name);
        break;
      case "Vec":
      case "Option":
        collectUserTypeRefs(t.element, out);
        break;
      case "Result":
        collectUserTypeRefs(t.ok, out);
        collectUserTypeRefs(t.err, out);
        break;
      case "Fn":
        for (const p of t.params) collectUserTypeRefs(p, out);
        collectUserTypeRefs(t.returnType, out);
        break;
    }
  };

  const typeDeps = new Map<string, { deps: Set<string>; span: ByteSpan; ownerId?: string }>();
  for (const r of irRecords) {
    const deps = new Set<string>();
    for (const f of r.fields) collectUserTypeRefs(f.type, deps);
    typeDeps.set(r.name, { deps, span: r.span, ownerId: r.ownerId });
  }
  for (const e of irEnums) {
    const deps = new Set<string>();
    for (const c of e.cases) {
      if (c.payloadType) collectUserTypeRefs(c.payloadType, deps);
    }
    typeDeps.set(e.name, { deps, span: e.span, ownerId: e.ownerId });
  }

  const visitState = new Map<string, "visiting" | "done">();
  const dfsCycle = (name: string, stack: string[]) => {
    visitState.set(name, "visiting");
    const info = typeDeps.get(name);
    if (info) {
      for (const dep of info.deps) {
        const st = visitState.get(dep);
        if (st === "visiting") {
          const cycle = [...stack.slice(stack.indexOf(dep)), dep].join(" -> ");
          err("E_TYPE", `Recursive user type cycle is not permitted: ${cycle}`, info.span, info.ownerId);
        } else if (!st) {
          dfsCycle(dep, [...stack, dep]);
        }
      }
    }
    visitState.set(name, "done");
  };
  for (const name of typeDeps.keys()) {
    if (!visitState.has(name)) dfsCycle(name, [name]);
  }

  // --- Pass 1E: Export visibility & transferable-data checks ---
  const findPrivateType = (t: SlopType, visited = new Set<string>()): string | null => {
    switch (t.kind) {
      case "Vec":
      case "Option":
        return findPrivateType(t.element, visited);
      case "Result":
        return findPrivateType(t.ok, visited) ?? findPrivateType(t.err, visited);
      case "Fn":
        for (const p of t.params) {
          const r = findPrivateType(p, visited);
          if (r) return r;
        }
        return findPrivateType(t.returnType, visited);
      case "Record":
      case "Enum": {
        const key = typeKey(t.moduleName, t.name);
        if (visited.has(key)) return null;
        visited.add(key);
        const def = typeRegistry[key];
        if (!def) return null;
        if (!def.exported) return def.name;
        if (def.kind === "RecordDecl") {
          for (const f of def.fields) {
            const r = findPrivateType(f.type, visited);
            if (r) return r;
          }
        } else {
          for (const c of def.cases) {
            if (c.payloadType) {
              const r = findPrivateType(c.payloadType, visited);
              if (r) return r;
            }
          }
        }
        return null;
      }
      default:
        return null;
    }
  };

  const containsFnType = (t: SlopType, visited = new Set<string>()): boolean => {
    switch (t.kind) {
      case "Fn":
        return true;
      case "Vec":
      case "Option":
        return containsFnType(t.element, visited);
      case "Result":
        return containsFnType(t.ok, visited) || containsFnType(t.err, visited);
      case "Record":
      case "Enum": {
        const key = typeKey(t.moduleName, t.name);
        if (visited.has(key)) return false;
        visited.add(key);
        const def = typeRegistry[key];
        if (!def) return false;
        if (def.kind === "RecordDecl") {
          return def.fields.some((f) => containsFnType(f.type, visited));
        }
        return def.cases.some((c) => c.payloadType !== undefined && containsFnType(c.payloadType, visited));
      }
      default:
        return false;
    }
  };

  const supportsEq = (t: SlopType, visited = new Set<string>()): boolean => {
    switch (t.kind) {
      case "Int":
      case "Bool":
      case "String":
      case "Unit":
      case "ForeignError":
        return true;
      case "Fn":
        return false;
      case "Vec":
      case "Option":
        return supportsEq(t.element, visited);
      case "Result":
        return supportsEq(t.ok, visited) && supportsEq(t.err, visited);
      case "Record":
      case "Enum": {
        const key = typeKey(t.moduleName, t.name);
        if (visited.has(key)) return true;
        visited.add(key);
        const def = typeRegistry[key];
        if (!def) return false;
        if (def.kind === "RecordDecl") {
          return def.fields.every((f) => supportsEq(f.type, visited));
        }
        return def.cases.every((c) => !c.payloadType || supportsEq(c.payloadType, visited));
      }
    }
  };

  for (const r of irRecords) {
    if (!r.exported) continue;
    for (const f of r.fields) {
      const priv = findPrivateType(f.type);
      if (priv) {
        err("E_TYPE", `Exported record '${r.name}' field '${f.name}' exposes private type '${priv}'`, f.span, r.ownerId);
      }
    }
  }
  for (const e of irEnums) {
    if (!e.exported) continue;
    for (const c of e.cases) {
      if (c.payloadType) {
        const priv = findPrivateType(c.payloadType);
        if (priv) {
          err("E_TYPE", `Exported enum '${e.name}' case '${c.name}' exposes private type '${priv}'`, c.span, e.ownerId);
        }
      }
    }
  }
  for (const dc of validDefns) {
    const entry = decls.get(dc.name);
    if (!entry || entry.kind !== "Function" || !entry.exported) continue;
    for (const p of entry.params) {
      const priv = findPrivateType(p.type);
      if (priv) {
        err("E_TYPE", `Exported function '${dc.name}' parameter '${p.name}' exposes private type '${priv}'`, p.span, entry.ownerId);
      }
      if (containsFnType(p.type)) {
        err(
          "E_TYPE",
          `Exported function '${dc.name}' parameter '${p.name}' cannot contain function type 'Fn' at the JS facade boundary`,
          p.span,
          entry.ownerId,
        );
      }
    }
    const privRet = findPrivateType(entry.returnType);
    if (privRet) {
      err("E_TYPE", `Exported function '${dc.name}' return type exposes private type '${privRet}'`, dc.returnType.span, entry.ownerId);
    }
    if (containsFnType(entry.returnType)) {
      err(
        "E_TYPE",
        `Exported function '${dc.name}' return type cannot contain function type 'Fn' at the JS facade boundary`,
        dc.returnType.span,
        entry.ownerId,
      );
    }
  }

  // --- Shared expression checking machinery ---
  let nextVarId = 0;

  interface CheckCtx {
    localReads?: Set<number>;
    references?: Set<string>;
    ownerId?: string;
    inContract: boolean;
    allowResult: boolean;
    resultType?: SlopType;
    unifier: TypeUnifier;
    deferredEqChecks: Array<{ type: InfType; span: ByteSpan }>;
    deferredZonkNodes: Array<{ assign: (t: SlopType) => void; type: InfType; span: ByteSpan }>;
  }

  const recordZonk = (ctx: CheckCtx, infType: InfType, span: ByteSpan, assign: (t: SlopType) => void) => {
    ctx.deferredZonkNodes.push({ assign, type: infType, span });
  };

  const finalizeCtx = (ctx: CheckCtx): boolean => {
    let ok = true;
    for (const eq of ctx.deferredEqChecks) {
      const z = ctx.unifier.zonk(eq.type);
      if (!z) {
        err("E_TYPE", `Cannot determine type for equality comparison (add an explicit type annotation)`, eq.span, ctx.ownerId);
        ok = false;
      } else if (!supportsEq(z)) {
        err("E_TYPE", `Type '${formatType(z)}' does not support structural equality`, eq.span, ctx.ownerId);
        ok = false;
      }
    }
    for (const node of ctx.deferredZonkNodes) {
      const z = ctx.unifier.zonk(node.type);
      if (!z) {
        err(
          "E_TYPE",
          `Ambiguous expression type '${ctx.unifier.format(node.type)}'; add an explicit type annotation`,
          node.span,
          ctx.ownerId,
        );
        ok = false;
      } else {
        node.assign(z);
      }
    }
    return ok;
  };

  const unifyExpected = (
    ctx: CheckCtx,
    actual: InfType,
    expected: InfType | undefined,
    span: ByteSpan,
    label: string,
  ): boolean => {
    if (!expected) return true;
    if (!ctx.unifier.unify(actual, expected)) {
      err(
        "E_TYPE",
        `${label}: expected ${ctx.unifier.format(expected)}, got ${ctx.unifier.format(actual)}`,
        span,
        ctx.ownerId,
      );
      return false;
    }
    return true;
  };

  const lookupEnumCase = (qualifiedName: string): { enumDef: EnumIr; caseDef: EnumCaseIr } | null => {
    const dot = qualifiedName.indexOf(".");
    if (dot < 0) return null;
    const enumName = qualifiedName.slice(0, dot);
    const caseName = qualifiedName.slice(dot + 1);
    const entry = decls.get(enumName);
    if (!entry || entry.kind !== "Enum") return null;
    const def = typeRegistry[typeKey(entry.moduleName, entry.name)];
    if (!def || def.kind !== "EnumDecl") return null;
    const caseDef = def.cases.find((c) => c.name === caseName);
    if (!caseDef) return null;
    return { enumDef: def, caseDef };
  };

  const checkBinderName = (
    name: string,
    span: ByteSpan,
    env: Map<string, LocalBinding>,
    ctx: CheckCtx,
    kindLabel: string,
  ): boolean => {
    if (RESERVED_BINDERS.has(name)) {
      err("E_SCOPE", `Reserved name '${name}' cannot be bound as a ${kindLabel}`, span, ctx.ownerId);
      return false;
    }
    const existingDecl = decls.get(name);
    if (existingDecl) {
      err("E_SCOPE", `${kindLabel} '${name}' shadows module declaration '${name}'`, span, ctx.ownerId, [
        { message: "Module declaration here", span: existingDecl.span },
      ]);
      return false;
    }
    const existingLocal = env.get(name);
    if (existingLocal) {
      err("E_SCOPE", `${kindLabel} '${name}' shadows outer binding '${name}'`, span, ctx.ownerId, [
        { message: "Outer binding here", span: existingLocal.span },
      ]);
      return false;
    }
    return true;
  };

  const checkPattern = (
    pat: PatternCst,
    expectedType: SlopType,
    env: Map<string, LocalBinding>,
    armBindings: Map<string, LocalBinding>,
    ctx: CheckCtx,
  ): PatternIr | null => {
    switch (pat.kind) {
      case "WildcardPat":
        return { kind: "WildcardPat", span: pat.span };

      case "BoolPat":
        if (expectedType.kind !== "Bool") {
          err("E_TYPE", `Boolean pattern cannot match type '${formatType(expectedType)}'`, pat.span, ctx.ownerId);
          return null;
        }
        return { kind: "BoolPat", value: pat.value, span: pat.span };

      case "BindPat": {
        if (armBindings.has(pat.name)) {
          err("E_SCOPE", `Duplicate pattern variable '${pat.name}' in match arm`, pat.span, ctx.ownerId, [
            { message: "First bound here", span: armBindings.get(pat.name)!.span },
          ]);
          return null;
        }
        if (!checkBinderName(pat.name, pat.span, env, ctx, "pattern binder")) {
          return null;
        }
        const binding: LocalBinding = {
          varId: nextVarId++,
          name: pat.name,
          type: expectedType,
          span: pat.span,
          used: false,
          isParam: false,
        };
        armBindings.set(pat.name, binding);
        return { kind: "BindPat", varId: binding.varId, name: pat.name, type: expectedType, span: pat.span };
      }

      case "CtorPat": {
        if (pat.name === "None") {
          if (expectedType.kind !== "Option") {
            err("E_TYPE", `Pattern 'None' requires Option<T>, got '${formatType(expectedType)}'`, pat.span, ctx.ownerId);
            return null;
          }
          if (pat.payload) {
            err("E_ARITY", "'None' pattern takes no payload", pat.payload.span, ctx.ownerId);
            return null;
          }
          return { kind: "CtorPat", ctorKind: "None", displayName: "None", caseName: "None", span: pat.span };
        }
        if (pat.name === "Some") {
          if (expectedType.kind !== "Option") {
            err("E_TYPE", `Pattern 'Some' requires Option<T>, got '${formatType(expectedType)}'`, pat.span, ctx.ownerId);
            return null;
          }
          if (!pat.payload) {
            err("E_ARITY", "'Some' pattern requires 1 payload pattern", pat.span, ctx.ownerId);
            return null;
          }
          const sub = checkPattern(pat.payload, expectedType.element, env, armBindings, ctx);
          if (!sub) return null;
          return { kind: "CtorPat", ctorKind: "Some", displayName: "Some", caseName: "Some", payload: sub, span: pat.span };
        }
        if (pat.name === "Ok" || pat.name === "Err") {
          if (expectedType.kind !== "Result") {
            err("E_TYPE", `Pattern '${pat.name}' requires Result<T, E>, got '${formatType(expectedType)}'`, pat.span, ctx.ownerId);
            return null;
          }
          if (!pat.payload) {
            err("E_ARITY", `'${pat.name}' pattern requires 1 payload pattern`, pat.span, ctx.ownerId);
            return null;
          }
          const subType = pat.name === "Ok" ? expectedType.ok : expectedType.err;
          const sub = checkPattern(pat.payload, subType, env, armBindings, ctx);
          if (!sub) return null;
          return {
            kind: "CtorPat",
            ctorKind: pat.name,
            displayName: pat.name,
            caseName: pat.name,
            payload: sub,
            span: pat.span,
          };
        }
        if (pat.name === "ForeignError.Rejected" || pat.name === "ForeignError.InvalidOutput") {
          if (expectedType.kind !== "ForeignError") {
            err("E_TYPE", `Pattern '${pat.name}' requires ForeignError, got '${formatType(expectedType)}'`, pat.span, ctx.ownerId);
            return null;
          }
          if (pat.payload) {
            err("E_ARITY", `'${pat.name}' takes no payload`, pat.payload.span, ctx.ownerId);
            return null;
          }
          const caseName = pat.name.slice("ForeignError.".length);
          return {
            kind: "CtorPat",
            ctorKind: "ForeignError",
            displayName: pat.name,
            caseName,
            span: pat.span,
          };
        }
        const resolved = lookupEnumCase(pat.name);
        if (!resolved) {
          err("E_NAME", `Unknown constructor pattern '${pat.name}'`, pat.nameToken.span, ctx.ownerId);
          return null;
        }
        if (
          expectedType.kind !== "Enum" ||
          expectedType.moduleName !== resolved.enumDef.moduleName ||
          expectedType.name !== resolved.enumDef.name
        ) {
          err(
            "E_TYPE",
            `Pattern '${pat.name}' belongs to enum '${resolved.enumDef.name}', cannot match '${formatType(expectedType)}'`,
            pat.span,
            ctx.ownerId,
          );
          return null;
        }
        if (resolved.caseDef.payloadType) {
          if (!pat.payload) {
            err("E_ARITY", `Enum case '${pat.name}' requires a payload pattern`, pat.span, ctx.ownerId);
            return null;
          }
          const sub = checkPattern(pat.payload, resolved.caseDef.payloadType, env, armBindings, ctx);
          if (!sub) return null;
          return {
            kind: "CtorPat",
            ctorKind: "EnumCase",
            displayName: pat.name,
            caseName: resolved.caseDef.name,
            payload: sub,
            span: pat.span,
          };
        } else {
          if (pat.payload) {
            err("E_ARITY", `Enum case '${pat.name}' takes no payload`, pat.payload.span, ctx.ownerId);
            return null;
          }
          return {
            kind: "CtorPat",
            ctorKind: "EnumCase",
            displayName: pat.name,
            caseName: resolved.caseDef.name,
            span: pat.span,
          };
        }
      }
    }
  };

  const checkExpr = (
    expr: ExprCst,
    env: Map<string, LocalBinding>,
    ctx: CheckCtx,
    expected?: InfType,
  ): { ir: ExprIr; type: InfType } | null => {
    switch (expr.kind) {
      case "IntLitExpr": {
        if (!unifyExpected(ctx, T_INT, expected, expr.span, "Type mismatch")) return null;
        return { ir: { kind: "IntLit", value: expr.value, type: T_INT, span: expr.span }, type: T_INT };
      }

      case "BoolLitExpr": {
        if (!unifyExpected(ctx, T_BOOL, expected, expr.span, "Type mismatch")) return null;
        return { ir: { kind: "BoolLit", value: expr.value, type: T_BOOL, span: expr.span }, type: T_BOOL };
      }

      case "StringLitExpr": {
        if (expr.scalarCount > profile.maxStringScalars) {
          err(
            "E_LIMIT",
            `String literal length ${expr.scalarCount} exceeds profile maxStringScalars (${profile.maxStringScalars})`,
            expr.span,
            ctx.ownerId,
          );
          return null;
        }
        if (!unifyExpected(ctx, T_STRING, expected, expr.span, "Type mismatch")) return null;
        return {
          ir: { kind: "StringLit", value: expr.value, scalarCount: expr.scalarCount, type: T_STRING, span: expr.span },
          type: T_STRING,
        };
      }

      case "UnitLitExpr": {
        if (!unifyExpected(ctx, T_UNIT, expected, expr.span, "Type mismatch")) return null;
        return { ir: { kind: "UnitLit", type: T_UNIT, span: expr.span }, type: T_UNIT };
      }

      case "VectorExpr": {
        const elemType = ctx.unifier.fresh();
        const vecType: InfType = { kind: "Vec", element: elemType };
        if (!unifyExpected(ctx, vecType, expected, expr.span, "Vector type mismatch")) return null;
        const elements: ExprIr[] = [];
        for (const el of expr.elements) {
          const checked = checkExpr(el, env, ctx, elemType);
          if (!checked) return null;
          elements.push(checked.ir);
        }
        const ir: ExprIr = { kind: "Vector", elements, type: T_UNIT, span: expr.span };
        recordZonk(ctx, vecType, expr.span, (t) => {
          ir.type = t;
        });
        return { ir, type: vecType };
      }

      case "RefExpr": {
        if (expr.name === "result") {
          if (!ctx.allowResult || !ctx.resultType) {
            err("E_SCOPE", "'result' is only in scope inside 'ensures' postconditions", expr.span, ctx.ownerId);
            return null;
          }
          if (!unifyExpected(ctx, ctx.resultType, expected, expr.span, "Type mismatch")) return null;
          return { ir: { kind: "ResultRef", type: ctx.resultType, span: expr.span }, type: ctx.resultType };
        }

        if (expr.name === "_") {
          err("E_SCOPE", "'_' is a pattern wildcard and cannot be used as a value", expr.span, ctx.ownerId);
          return null;
        }

        if (expr.name === "None") {
          const elVar = ctx.unifier.fresh();
          const optType: InfType = { kind: "Option", element: elVar };
          if (!unifyExpected(ctx, optType, expected, expr.span, "Type mismatch")) return null;
          const ir: ExprIr = {
            kind: "Construct",
            ctorKind: "None",
            displayName: "None",
            caseName: "None",
            type: T_UNIT,
            span: expr.span,
          };
          recordZonk(ctx, optType, expr.span, (t) => {
            ir.type = t;
          });
          return { ir, type: optType };
        }

        if (expr.name === "Some" || expr.name === "Ok" || expr.name === "Err") {
          err("E_TYPE", `Constructor '${expr.name}' requires an argument and is not a first-class function value`, expr.span, ctx.ownerId);
          return null;
        }

        if (expr.name === "ForeignError.Rejected" || expr.name === "ForeignError.InvalidOutput") {
          if (!unifyExpected(ctx, T_FOREIGN_ERROR, expected, expr.span, "Type mismatch")) return null;
          const caseName = expr.name.slice("ForeignError.".length);
          return {
            ir: {
              kind: "Construct",
              ctorKind: "ForeignError",
              displayName: expr.name,
              caseName,
              type: T_FOREIGN_ERROR,
              span: expr.span,
            },
            type: T_FOREIGN_ERROR,
          };
        }

        if (expr.name.includes(".")) {
          // Local paths are sugar for ordinary field expressions. Local names
          // cannot shadow enum declarations, so Enum.Case remains unambiguous.
          const [root, ...fields] = expr.name.split(".");
          if (root === "result" || env.has(root!)) {
            if (fields.length > profile.maxSyntaxNesting) {
              err("E_LIMIT", "Field path exceeds syntax nesting limit", expr.span, ctx.ownerId);
              return null;
            }
            let target: ExprCst = { ...expr, name: root! };
            for (const fieldName of fields) {
              target = { kind: "FieldExpr", keywordToken: expr.token, target, fieldToken: expr.token,
                fieldName, span: expr.span };
            }
            return checkExpr(target, env, ctx, expected);
          }
          const resolved = lookupEnumCase(expr.name);
          if (!resolved) {
            err("E_NAME", `Unknown qualified name '${expr.name}'`, expr.span, ctx.ownerId);
            return null;
          }
          if (resolved.caseDef.payloadType) {
            err(
              "E_TYPE",
              `Enum constructor '${expr.name}' requires a payload argument and is not a first-class function value`,
              expr.span,
              ctx.ownerId,
            );
            return null;
          }
          const enumType: SlopType = {
            kind: "Enum",
            moduleName: resolved.enumDef.moduleName,
            name: resolved.enumDef.name,
          };
          if (!unifyExpected(ctx, enumType, expected, expr.span, "Type mismatch")) return null;
          return {
            ir: {
              kind: "Construct",
              ctorKind: "EnumCase",
              displayName: expr.name,
              enumModule: resolved.enumDef.moduleName,
              enumName: resolved.enumDef.name,
              caseName: resolved.caseDef.name,
              type: enumType,
              span: expr.span,
            },
            type: enumType,
          };
        }

        const local = env.get(expr.name);
        if (local) {
          local.used = true;
          ctx.localReads?.add(local.varId);
          if (!unifyExpected(ctx, local.type, expected, expr.span, "Type mismatch")) return null;
          return {
            ir: { kind: "VarRef", varId: local.varId, name: local.name, type: local.type, span: expr.span },
            type: local.type,
          };
        }

        const decl = decls.get(expr.name);
        if (decl) {
          if (decl.kind === "Function") {
            if (ctx.inContract) {
              err(
                "E_CONTRACT_FORM",
                `Named function reference '${expr.name}' is not permitted in contracts`,
                expr.span,
                ctx.ownerId,
              );
              return null;
            }
            ctx.references?.add(decl.name);
            const fnType: FnType = {
              kind: "Fn",
              params: decl.params.map((p) => p.type),
              returnType: decl.returnType,
            };
            if (!unifyExpected(ctx, fnType, expected, expr.span, "Function value type mismatch")) return null;
            return {
              ir: {
                kind: "FnRef",
                moduleName: decl.moduleName,
                fnId: decl.fnId,
                name: decl.name,
                type: fnType,
                span: expr.span,
              },
              type: fnType,
            };
          }
          err("E_TYPE", `'${expr.name}' is a ${decl.kind.toLowerCase()} type, not a runtime value`, expr.span, ctx.ownerId);
          return null;
        }

        if (ALL_PRIMITIVES.has(expr.name)) {
          err("E_TYPE", `Primitive '${expr.name}' cannot be used as a first-class value`, expr.span, ctx.ownerId);
          return null;
        }

        err("E_NAME", `Unbound name '${expr.name}'${hint(expr.name, env.keys())}`, expr.span, ctx.ownerId);
        return null;
      }

      case "RecordInitExpr": {
        const entry = decls.get(expr.recordName);
        if (!entry || entry.kind !== "Record") {
          err("E_NAME", `Unknown record type '${expr.recordName}'`, expr.nameToken.span, ctx.ownerId);
          return null;
        }
        const def = typeRegistry[typeKey(entry.moduleName, entry.name)];
        if (!def || def.kind !== "RecordDecl") return null;
        const recType: SlopType = { kind: "Record", moduleName: def.moduleName, name: def.name };
        if (!unifyExpected(ctx, recType, expected, expr.span, "Record type mismatch")) return null;

        const fieldMap = new Map(def.fields.map((f) => [f.name, f.type]));
        const provided = new Set<string>();
        const irFields: FieldInitIr[] = [];
        let ok = true;

        for (const fInit of expr.fields) {
          if (provided.has(fInit.name)) {
            err("E_TYPE", `Duplicate field ':${fInit.name}' in '${def.name}' construction`, fInit.keywordToken.span, ctx.ownerId);
            ok = false;
            continue;
          }
          const expectedFieldType = fieldMap.get(fInit.name);
          if (!expectedFieldType) {
            err("E_TYPE", `Unknown field ':${fInit.name}' for record '${def.name}'${hint(fInit.name, fieldMap.keys())}`, fInit.keywordToken.span, ctx.ownerId);
            ok = false;
            continue;
          }
          provided.add(fInit.name);
          const checkedVal = checkExpr(fInit.value, env, ctx, expectedFieldType);
          if (!checkedVal) {
            ok = false;
            continue;
          }
          irFields.push({ name: fInit.name, value: checkedVal.ir, span: fInit.span });
        }
        for (const declField of def.fields) {
          if (!provided.has(declField.name)) {
            err("E_TYPE", `Missing required field ':${declField.name}' in '${def.name}' construction`, expr.span, ctx.ownerId);
            ok = false;
          }
        }
        if (!ok) return null;
        return {
          ir: {
            kind: "RecordInit",
            recordModule: def.moduleName,
            recordName: def.name,
            fields: irFields,
            type: recType,
            span: expr.span,
          },
          type: recType,
        };
      }

      case "FieldExpr": {
        const targetRes = checkExpr(expr.target, env, ctx);
        if (!targetRes) return null;
        const targetType = ctx.unifier.prune(targetRes.type);
        if (targetType.kind !== "Record") {
          err(
            "E_TYPE",
            `'field' requires a known record value, got '${ctx.unifier.format(targetType)}'`,
            expr.target.span,
            ctx.ownerId,
          );
          return null;
        }
        const def = typeRegistry[typeKey(targetType.moduleName, targetType.name)];
        if (!def || def.kind !== "RecordDecl") {
          err("E_TYPE", `Record definition for '${targetType.name}' is unavailable`, expr.span, ctx.ownerId);
          return null;
        }
        const fieldDef = def.fields.find((f) => f.name === expr.fieldName);
        if (!fieldDef) {
          err("E_TYPE", `Record '${def.name}' has no field ':${expr.fieldName}'${hint(expr.fieldName, def.fields.map(f => f.name))}`, expr.fieldToken.span, ctx.ownerId);
          return null;
        }
        if (!unifyExpected(ctx, fieldDef.type, expected, expr.span, "Field type mismatch")) return null;
        return {
          ir: { kind: "Field", target: targetRes.ir, fieldName: expr.fieldName, type: fieldDef.type, span: expr.span },
          type: fieldDef.type,
        };
      }

      case "WithExpr": {
        const targetRes = checkExpr(expr.target, env, ctx, expected);
        if (!targetRes) return null;
        const targetType = ctx.unifier.prune(targetRes.type);
        if (targetType.kind !== "Record") {
          err(
            "E_TYPE",
            `'with' requires a known record value, got '${ctx.unifier.format(targetType)}'`,
            expr.target.span,
            ctx.ownerId,
          );
          return null;
        }
        const def = typeRegistry[typeKey(targetType.moduleName, targetType.name)];
        if (!def || def.kind !== "RecordDecl") return null;
        const recType: SlopType = { kind: "Record", moduleName: def.moduleName, name: def.name };
        if (!unifyExpected(ctx, recType, expected, expr.span, "'with' type mismatch")) return null;

        const fieldMap = new Map(def.fields.map((f) => [f.name, f.type]));
        const seen = new Set<string>();
        const irUpdates: FieldInitIr[] = [];
        let ok = true;

        for (const u of expr.updates) {
          if (seen.has(u.name)) {
            err("E_TYPE", `Duplicate replacement field ':${u.name}' in 'with'`, u.keywordToken.span, ctx.ownerId);
            ok = false;
            continue;
          }
          const ft = fieldMap.get(u.name);
          if (!ft) {
            err("E_TYPE", `Record '${def.name}' has no field ':${u.name}'${hint(u.name, fieldMap.keys())}`, u.keywordToken.span, ctx.ownerId);
            ok = false;
            continue;
          }
          seen.add(u.name);
          const valRes = checkExpr(u.value, env, ctx, ft);
          if (!valRes) {
            ok = false;
            continue;
          }
          irUpdates.push({ name: u.name, value: valRes.ir, span: u.span });
        }
        if (!ok) return null;
        return {
          ir: { kind: "With", target: targetRes.ir, updates: irUpdates, type: recType, span: expr.span },
          type: recType,
        };
      }

      case "LetExpr": {
        let annType: SlopType | undefined;
        if (expr.typeAnnotation) {
          const resolved = resolveType(expr.typeAnnotation, ctx.ownerId);
          if (!resolved) return null;
          annType = resolved;
        }
        // Check initializer BEFORE extending env (no self-reference)
        const initRes = checkExpr(expr.init, env, ctx, annType);
        if (!initRes) return null;

        // Per spec §5: let initializers must have a concrete type before checking body
        const concreteInitType = ctx.unifier.zonk(initRes.type);
        if (!concreteInitType) {
          err(
            "E_TYPE",
            `Cannot infer unique type for binding '${expr.name}' (got ${ctx.unifier.format(initRes.type)}); add an explicit 'let ${expr.name}: Type = ...' annotation`,
            expr.init.span,
            ctx.ownerId,
          );
          return null;
        }

        if (!checkBinderName(expr.name, expr.nameToken.span, env, ctx, "local binding")) {
          return null;
        }

        const binding: LocalBinding = {
          varId: nextVarId++,
          name: expr.name,
          type: concreteInitType,
          span: expr.nameToken.span,
          used: false,
          isParam: false,
        };
        const bodyEnv = new Map(env);
        bodyEnv.set(expr.name, binding);

        const bodyRes = checkExpr(expr.body, bodyEnv, ctx, expected);
        if (!bodyRes) return null;

        if (!binding.used) {
          err("E_UNUSED_BINDING", `Unused local binding '${expr.name}'`, expr.nameToken.span, ctx.ownerId);
        }

        const ir: ExprIr = {
          kind: "Let",
          varId: binding.varId,
          name: expr.name,
          annotatedType: annType,
          init: initRes.ir,
          body: bodyRes.ir,
          type: T_UNIT,
          span: expr.span,
        };
        recordZonk(ctx, bodyRes.type, expr.span, (t) => {
          ir.type = t;
        });
        return { ir, type: bodyRes.type };
      }

      case "IfExpr": {
        const condRes = checkExpr(expr.condition, env, ctx, T_BOOL);
        const branchType = expected ?? ctx.unifier.fresh();
        const thenRes = checkExpr(expr.thenBranch, env, ctx, branchType);
        const elseRes = checkExpr(expr.elseBranch, env, ctx, branchType);
        if (!condRes || !thenRes || !elseRes) return null;
        const ir: ExprIr = {
          kind: "If",
          condition: condRes.ir,
          thenBranch: thenRes.ir,
          elseBranch: elseRes.ir,
          type: T_UNIT,
          span: expr.span,
        };
        recordZonk(ctx, branchType, expr.span, (t) => {
          ir.type = t;
        });
        return { ir, type: branchType };
      }

      case "CondExpr": {
        const resType = expected ?? ctx.unifier.fresh();
        const irCases: Array<{ predicate: ExprIr; value: ExprIr; span: ByteSpan }> = [];
        let ok = true;
        for (const c of expr.cases) {
          const pRes = checkExpr(c.predicate, env, ctx, T_BOOL);
          const vRes = checkExpr(c.value, env, ctx, resType);
          if (!pRes || !vRes) {
            ok = false;
            continue;
          }
          irCases.push({ predicate: pRes.ir, value: vRes.ir, span: c.span });
        }
        const elseRes = checkExpr(expr.elseBranch, env, ctx, resType);
        if (!ok || !elseRes) return null;
        const ir: ExprIr = {
          kind: "Cond",
          cases: irCases,
          elseBranch: elseRes.ir,
          type: T_UNIT,
          span: expr.span,
        };
        recordZonk(ctx, resType, expr.span, (t) => {
          ir.type = t;
        });
        return { ir, type: resType };
      }

      case "MatchExpr": {
        const subjRes = checkExpr(expr.subject, env, ctx);
        if (!subjRes) return null;
        const subjType = ctx.unifier.zonk(subjRes.type);
        if (!subjType) {
          err(
            "E_TYPE",
            `Cannot determine match subject type (got ${ctx.unifier.format(subjRes.type)}); add a type annotation`,
            expr.subject.span,
            ctx.ownerId,
          );
          return null;
        }

        const resType = expected ?? ctx.unifier.fresh();
        const irArms: MatchArmIr[] = [];
        const seenMatrix: CovPat[][] = [];
        let ok = true;

        for (const arm of expr.arms) {
          const armBindings = new Map<string, LocalBinding>();
          const patIr = checkPattern(arm.pattern, subjType, env, armBindings, ctx);
          if (!patIr) {
            ok = false;
            continue;
          }
          const covPat = toCovPat(patIr);
          if (!isUseful(seenMatrix, [covPat], [subjType], typeRegistry)) {
            err("E_MATCH", "Unreachable match arm: previous arms already cover all matching values", arm.pattern.span, ctx.ownerId);
            ok = false;
          }
          seenMatrix.push([covPat]);

          const armEnv = new Map(env);
          for (const [k, v] of armBindings) armEnv.set(k, v);
          const bodyRes = checkExpr(arm.body, armEnv, ctx, resType);
          if (!bodyRes) {
            ok = false;
            continue;
          }
          for (const b of armBindings.values()) {
            if (!b.used) {
              err("E_UNUSED_BINDING", `Unused pattern binding '${b.name}' (use '_' to discard)`, b.span, ctx.ownerId);
            }
          }
          irArms.push({ pattern: patIr, body: bodyRes.ir, span: arm.span });
        }

        if (ok && isUseful(seenMatrix, [{ kind: "Wild" }], [subjType], typeRegistry)) {
          const witness = findMissingWitness(seenMatrix, [subjType], typeRegistry) ?? "_";
          err("E_MATCH", `Non-exhaustive match on '${formatType(subjType)}': missing case '${witness}'`, expr.span, ctx.ownerId);
          ok = false;
        }
        if (!ok) return null;

        const ir: ExprIr = {
          kind: "Match",
          subject: subjRes.ir,
          arms: irArms,
          type: T_UNIT,
          span: expr.span,
        };
        recordZonk(ctx, resType, expr.span, (t) => {
          ir.type = t;
        });
        return { ir, type: resType };
      }

      case "FnExpr": {
        if (ctx.inContract) {
          err("E_CONTRACT_FORM", "Lambda 'fn' expressions are not permitted inside contracts", expr.span, ctx.ownerId);
          return null;
        }
        const fnEnv = new Map(env);
        const irParams: ParamIr[] = [];
        const paramTypes: SlopType[] = [];
        let ok = true;
        for (const p of expr.params) {
          const pt = resolveType(p.type, ctx.ownerId);
          if (!pt) {
            ok = false;
            continue;
          }
          if (!checkBinderName(p.name, p.nameToken.span, fnEnv, ctx, "lambda parameter")) {
            ok = false;
            continue;
          }
          const binding: LocalBinding = {
            varId: nextVarId++,
            name: p.name,
            type: pt,
            span: p.nameToken.span,
            used: false,
            isParam: true,
          };
          fnEnv.set(p.name, binding);
          irParams.push({ varId: binding.varId, name: p.name, type: pt, span: p.span });
          paramTypes.push(pt);
        }
        const retType = resolveType(expr.returnType, ctx.ownerId);
        if (!ok || !retType) return null;

        const fnType: FnType = { kind: "Fn", params: paramTypes, returnType: retType };
        if (!unifyExpected(ctx, fnType, expected, expr.span, "Lambda type mismatch")) return null;

        const bodyRes = checkExpr(expr.body, fnEnv, ctx, retType);
        if (!bodyRes) return null;
        for (const p of irParams) {
          const b = fnEnv.get(p.name);
          if (b && !b.used) {
            warn("E_UNUSED_BINDING", `Unused lambda parameter '${p.name}'`, b.span, ctx.ownerId);
          }
        }
        return {
          ir: { kind: "Fn", params: irParams, returnType: retType, body: bodyRes.ir, type: fnType, span: expr.span },
          type: fnType,
        };
      }

      case "CallExpr":
        return checkCall(expr, env, ctx, expected);
    }
  };

  const checkCall = (
    expr: Extract<ExprCst, { kind: "CallExpr" }>,
    env: Map<string, LocalBinding>,
    ctx: CheckCtx,
    expected?: InfType,
  ): { ir: ExprIr; type: InfType } | null => {
    if (expr.callee.kind === "RefExpr") {
      const name = expr.callee.name;

      // 1. Built-in payload constructors: Some, Ok, Err
      if (name === "Some" || name === "Ok" || name === "Err") {
        if (expr.args.length !== 1) {
          err("E_ARITY", `Constructor '${name}' expects 1 argument, got ${expr.args.length}`, expr.span, ctx.ownerId);
          return null;
        }
        if (name === "Some") {
          const elVar = ctx.unifier.fresh();
          const optType: InfType = { kind: "Option", element: elVar };
          if (!unifyExpected(ctx, optType, expected, expr.span, "Type mismatch")) return null;
          const argRes = checkExpr(expr.args[0]!, env, ctx, elVar);
          if (!argRes) return null;
          const ir: ExprIr = {
            kind: "Construct",
            ctorKind: "Some",
            displayName: "Some",
            caseName: "Some",
            payload: argRes.ir,
            type: T_UNIT,
            span: expr.span,
          };
          recordZonk(ctx, optType, expr.span, (t) => {
            ir.type = t;
          });
          return { ir, type: optType };
        }
        const okVar = ctx.unifier.fresh();
        const errVar = ctx.unifier.fresh();
        const resType: InfType = { kind: "Result", ok: okVar, err: errVar };
        if (!unifyExpected(ctx, resType, expected, expr.span, "Type mismatch")) return null;
        const argRes = checkExpr(expr.args[0]!, env, ctx, name === "Ok" ? okVar : errVar);
        if (!argRes) return null;
        const ir: ExprIr = {
          kind: "Construct",
          ctorKind: name,
          displayName: name,
          caseName: name,
          payload: argRes.ir,
          type: T_UNIT,
          span: expr.span,
        };
        recordZonk(ctx, resType, expr.span, (t) => {
          ir.type = t;
        });
        return { ir, type: resType };
      }

      if (name === "None" || name === "ForeignError.Rejected" || name === "ForeignError.InvalidOutput") {
        err("E_ARITY", `Zero-payload constructor '${name}' is a value and cannot be called`, expr.span, ctx.ownerId);
        return null;
      }

      // 2. Qualified enum constructor
      if (name.includes(".")) {
        const resolved = lookupEnumCase(name);
        if (!resolved) {
          err("E_NAME", `Unknown constructor '${name}'`, expr.callee.span, ctx.ownerId);
          return null;
        }
        if (!resolved.caseDef.payloadType) {
          err("E_ARITY", `Zero-payload enum case '${name}' is a value and cannot be called`, expr.span, ctx.ownerId);
          return null;
        }
        if (expr.args.length !== 1) {
          err("E_ARITY", `Enum constructor '${name}' expects 1 argument, got ${expr.args.length}`, expr.span, ctx.ownerId);
          return null;
        }
        const enumType: SlopType = {
          kind: "Enum",
          moduleName: resolved.enumDef.moduleName,
          name: resolved.enumDef.name,
        };
        if (!unifyExpected(ctx, enumType, expected, expr.span, "Type mismatch")) return null;
        const payloadRes = checkExpr(expr.args[0]!, env, ctx, resolved.caseDef.payloadType);
        if (!payloadRes) return null;
        return {
          ir: {
            kind: "Construct",
            ctorKind: "EnumCase",
            displayName: name,
            enumModule: resolved.enumDef.moduleName,
            enumName: resolved.enumDef.name,
            caseName: resolved.caseDef.name,
            payload: payloadRes.ir,
            type: enumType,
            span: expr.span,
          },
          type: enumType,
        };
      }

      // 3. Built-in primitive call
      if (ALL_PRIMITIVES.has(name)) {
        if (ctx.inContract && CONTRACT_FORBIDDEN_PRIMITIVES.has(name)) {
          err("E_CONTRACT_FORM", `Primitive '${name}' is not permitted inside contracts`, expr.callee.span, ctx.ownerId);
          return null;
        }
        return checkPrimitiveCall(name as PrimitiveOp, expr.args, expr.span, env, ctx, expected);
      }

      // 4. Local Fn binding call
      const local = env.get(name);
      if (local) {
        if (ctx.inContract) {
          err("E_CONTRACT_FORM", `Calling local function value '${name}' is not permitted inside contracts`, expr.callee.span, ctx.ownerId);
          return null;
        }
        local.used = true;
        if (local.type.kind !== "Fn") {
          err("E_TYPE", `Cannot call non-function value '${name}' of type '${formatType(local.type)}'`, expr.callee.span, ctx.ownerId);
          return null;
        }
        return checkIndirectCall(
          { kind: "VarRef", varId: local.varId, name: local.name, type: local.type, span: expr.callee.span },
          local.type,
          expr.args,
          expr.span,
          env,
          ctx,
          expected,
        );
      }

      // 5. Named user function call
      const decl = decls.get(name);
      if (decl) {
        if (decl.kind !== "Function") {
          err("E_TYPE", `Cannot call ${decl.kind.toLowerCase()} '${name}' as a function`, expr.callee.span, ctx.ownerId);
          return null;
        }
        if (ctx.inContract) {
          err("E_CONTRACT_FORM", `User function '${name}' cannot be called inside contracts`, expr.callee.span, ctx.ownerId);
          return null;
        }
        ctx.references?.add(decl.name);
        if (expr.args.length !== decl.params.length) {
          err("E_ARITY", `Function '${name}' expects ${decl.params.length} argument(s), got ${expr.args.length}`, expr.span, ctx.ownerId);
          return null;
        }
        if (!unifyExpected(ctx, decl.returnType, expected, expr.span, "Return type mismatch")) return null;
        const checkedArgs: ExprIr[] = [];
        for (let i = 0; i < expr.args.length; i++) {
          const argRes = checkExpr(expr.args[i]!, env, ctx, decl.params[i]!.type);
          if (!argRes) return null;
          checkedArgs.push(argRes.ir);
        }
        return {
          ir: {
            kind: "UserCall",
            moduleName: decl.moduleName,
            fnId: decl.fnId,
            name: decl.name,
            args: checkedArgs,
            type: decl.returnType,
            span: expr.span,
          },
          type: decl.returnType,
        };
      }

      err("E_NAME", `Unbound callee '${name}'${hint(name, decls.size > 512 ? [] : [...decls.values()].filter(d => d.kind === "Function").map(d => d.name))}`, expr.callee.span, ctx.ownerId);
      return null;
    }

    if (ctx.inContract) {
      err("E_CONTRACT_FORM", "Indirect function calls are not permitted inside contracts", expr.callee.span, ctx.ownerId);
      return null;
    }
    const calleeRes = checkExpr(expr.callee, env, ctx);
    if (!calleeRes) return null;
    const calleeType = ctx.unifier.prune(calleeRes.type);
    if (calleeType.kind !== "Fn") {
      err(
        "E_TYPE",
        `Callee expression is not callable (has type '${ctx.unifier.format(calleeType)}')`,
        expr.callee.span,
        ctx.ownerId,
      );
      return null;
    }
    return checkIndirectCall(calleeRes.ir, calleeType, expr.args, expr.span, env, ctx, expected);
  };

  const checkIndirectCall = (
    calleeIr: ExprIr,
    calleeType: Extract<InfType, { kind: "Fn" }>,
    args: ExprCst[],
    span: ByteSpan,
    env: Map<string, LocalBinding>,
    ctx: CheckCtx,
    expected?: InfType,
  ): { ir: ExprIr; type: InfType } | null => {
    if (args.length !== calleeType.params.length) {
      err(
        "E_ARITY",
        `Function value expects ${calleeType.params.length} argument(s), got ${args.length}`,
        span,
        ctx.ownerId,
      );
      return null;
    }
    if (!unifyExpected(ctx, calleeType.returnType, expected, span, "Return type mismatch")) return null;
    const checkedArgs: ExprIr[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = checkExpr(args[i]!, env, ctx, calleeType.params[i]!);
      if (!a) return null;
      checkedArgs.push(a.ir);
    }
    const ir: ExprIr = { kind: "IndirectCall", callee: calleeIr, args: checkedArgs, type: T_UNIT, span };
    recordZonk(ctx, calleeType.returnType, span, (t) => {
      ir.type = t;
    });
    return { ir, type: calleeType.returnType };
  };

  const checkPrimitiveCall = (
    op: PrimitiveOp,
    args: ExprCst[],
    span: ByteSpan,
    env: Map<string, LocalBinding>,
    ctx: CheckCtx,
    expected?: InfType,
  ): { ir: ExprIr; type: InfType } | null => {
    const checkFixed = (paramTypes: InfType[], retType: InfType): { ir: ExprIr; type: InfType } | null => {
      if (args.length !== paramTypes.length) {
        err("E_ARITY", `Primitive '${op}' expects ${paramTypes.length} argument(s), got ${args.length}`, span, ctx.ownerId);
        return null;
      }
      if (!unifyExpected(ctx, retType, expected, span, "Type mismatch")) return null;
      const irArgs: ExprIr[] = [];
      for (let i = 0; i < args.length; i++) {
        const a = checkExpr(args[i]!, env, ctx, paramTypes[i]!);
        if (!a) return null;
        irArgs.push(a.ir);
      }
      const ir: ExprIr = { kind: "PrimCall", op, args: irArgs, type: T_UNIT, span };
      recordZonk(ctx, retType, span, (t) => {
        ir.type = t;
      });
      return { ir, type: retType };
    };

    switch (op) {
      case "+":
      case "*":
        return checkFixed([T_INT, T_INT], T_INT);
      case "-":
        if (args.length !== 1 && args.length !== 2) {
          err("E_ARITY", `Primitive '-' expects 1 or 2 arguments, got ${args.length}`, span, ctx.ownerId);
          return null;
        }
        return checkFixed(args.length === 1 ? [T_INT] : [T_INT, T_INT], T_INT);
      case "div":
      case "rem":
        return checkFixed([T_INT, T_INT], { kind: "Option", element: T_INT });
      case "<":
      case "<=":
      case ">":
      case ">=":
        return checkFixed([T_INT, T_INT], T_BOOL);
      case "=":
      case "!=": {
        if (args.length !== 2) {
          err("E_ARITY", `Primitive '${op}' expects 2 arguments, got ${args.length}`, span, ctx.ownerId);
          return null;
        }
        if (!unifyExpected(ctx, T_BOOL, expected, span, "Type mismatch")) return null;
        const eqVar = ctx.unifier.fresh();
        const a0 = checkExpr(args[0]!, env, ctx, eqVar);
        const a1 = checkExpr(args[1]!, env, ctx, eqVar);
        if (!a0 || !a1) return null;
        ctx.deferredEqChecks.push({ type: eqVar, span });
        return { ir: { kind: "PrimCall", op, args: [a0.ir, a1.ir], type: T_BOOL, span }, type: T_BOOL };
      }
      case "not":
        return checkFixed([T_BOOL], T_BOOL);
      case "and":
      case "or": {
        if (args.length < 2) {
          err("E_ARITY", `Primitive '${op}' expects at least 2 arguments, got ${args.length}`, span, ctx.ownerId);
          return null;
        }
        if (!unifyExpected(ctx, T_BOOL, expected, span, "Type mismatch")) return null;
        const irArgs: ExprIr[] = [];
        for (const a of args) {
          const r = checkExpr(a, env, ctx, T_BOOL);
          if (!r) return null;
          irArgs.push(r.ir);
        }
        return { ir: { kind: "PrimCall", op, args: irArgs, type: T_BOOL, span }, type: T_BOOL };
      }
      case "int-abs":
        return checkFixed([T_INT], T_INT);
      case "int-min":
      case "int-max":
        return checkFixed([T_INT, T_INT], T_INT);
      case "int-sqrt":
        return checkFixed([T_INT], { kind: "Option", element: T_INT });
      case "int-to-string":
        return checkFixed([T_INT], T_STRING);
      case "string-segments":
      case "string-split":
        return checkFixed([T_STRING, T_STRING], { kind: "Vec", element: T_STRING });
      case "string-join":
        return checkFixed([{ kind: "Vec", element: T_STRING }, T_STRING], T_STRING);
      case "string-utf8-length":
      case "string-length":
        return checkFixed([T_STRING], T_INT);
      case "string-append":
        return checkFixed([T_STRING, T_STRING], T_STRING);
      case "length": {
        const el = ctx.unifier.fresh();
        return checkFixed([{ kind: "Vec", element: el }], T_INT);
      }
      case "at": {
        const el = ctx.unifier.fresh();
        return checkFixed([{ kind: "Vec", element: el }, T_INT], { kind: "Option", element: el });
      }
      case "vec-push": {
        const el = ctx.unifier.fresh();
        return checkFixed([{ kind: "Vec", element: el }, el], { kind: "Vec", element: el });
      }
      case "vec-flatten":
      case "vec-slice":
      case "vec-concat": {
        const v: InfType = { kind: "Vec", element: ctx.unifier.fresh() };
        if (op === "vec-flatten") return checkFixed([{ kind: "Vec", element: v }], v);
        if (op === "vec-slice") return checkFixed([v, T_INT, T_INT], v);
        return checkFixed([v, v], v);
      }
      case "map":
      case "filter":
      case "filter-map": {
        const t = ctx.unifier.fresh();
        const u = op === "filter" ? t : ctx.unifier.fresh();
        const returnType: InfType = op === "filter" ? T_BOOL : op === "filter-map" ? { kind: "Option", element: u } : u;
        return checkFixed([{ kind: "Vec", element: t }, { kind: "Fn", params: [t], returnType }], {
          kind: "Vec",
          element: u,
        });
      }
      case "vec-scan":
      case "fold": {
        const a = ctx.unifier.fresh();
        const t = ctx.unifier.fresh();
        return checkFixed(
          [{ kind: "Fn", params: [a, t], returnType: a }, a, { kind: "Vec", element: t }],
          op === "vec-scan" ? { kind: "Vec", element: a } : a,
        );
      }
    }
  };

  // --- Pass 2: Check all function bodies & contracts ---
  const irFunctions: FunctionIr[] = [];
  const changeProbes: NonNullable<CheckResult["changeProbes"]> = [];

  for (const decl of validDefns) {
    const entry = decls.get(decl.name);
    if (!entry || entry.kind !== "Function" || !entry.local) continue;
    const ownerId = entry.ownerId;

    const env = new Map<string, LocalBinding>();
    const irParams: ParamIr[] = [];

    for (let i = 0; i < decl.params.length; i++) {
      const pCst = decl.params[i]!;
      const pSig = entry.params[i]!;
      if (RESERVED_BINDERS.has(pSig.name)) {
        err("E_SCOPE", `Reserved name '${pSig.name}' cannot be bound as a parameter`, pCst.nameToken.span, ownerId);
        continue;
      }
      const existingDecl = decls.get(pSig.name);
      if (existingDecl) {
        err("E_SCOPE", `Parameter '${pSig.name}' shadows module declaration '${pSig.name}'`, pCst.nameToken.span, ownerId, [
          { message: "Module declaration here", span: existingDecl.span },
        ]);
        continue;
      }
      const existingParam = env.get(pSig.name);
      if (existingParam) {
        err("E_SCOPE", `Duplicate parameter '${pSig.name}'`, pCst.nameToken.span, ownerId, [
          { message: "First declared here", span: existingParam.span },
        ]);
        continue;
      }
      const binding: LocalBinding = {
        varId: nextVarId++,
        name: pSig.name,
        type: pSig.type,
        span: pCst.nameToken.span,
        used: false,
        isParam: true,
      };
      env.set(pSig.name, binding);
      irParams.push({ varId: binding.varId, name: pSig.name, type: pSig.type, span: pSig.span });
    }

    const contractContext = (localReads?: Set<number>): CheckCtx => ({
      ownerId, localReads, inContract: true, allowResult: false,
      unifier: new TypeUnifier(), deferredEqChecks: [], deferredZonkNodes: [],
    });
    const checkPredicate = (predicate: ExprCst, bindings = env, reads?: Set<number>) => {
      const ctx = contractContext(reads);
      const res = checkExpr(predicate, bindings, ctx, T_BOOL);
      return res && finalizeCtx(ctx) ? res.ir : null;
    };
    const irRequires: ExprIr[] = [];
    for (const req of decl.requires) {
      const predicate = checkPredicate(req.predicate);
      if (predicate) irRequires.push(predicate);
    }

    const irEnsures: ExprIr[] = [];
    for (const ens of decl.ensures) {
      const ctx: CheckCtx = {
        ownerId,
        inContract: true,
        allowResult: true,
        resultType: entry.returnType,
        unifier: new TypeUnifier(),
        deferredEqChecks: [],
        deferredZonkNodes: [],
      };
      const res = checkExpr(ens.predicate, env, ctx, T_BOOL);
      if (res && finalizeCtx(ctx)) {
        irEnsures.push(res.ir);
      }
    }

    const references = new Set<string>();
    const bodyCtx: CheckCtx = {
      references,
      ownerId,
      inContract: false,
      allowResult: false,
      unifier: new TypeUnifier(),
      deferredEqChecks: [],
      deferredZonkNodes: [],
    };
    const result = entry.returnType;
    const rules: { error: string; predicate: ExprIr; value: ExprIr; span: ByteSpan }[] = [];
    let expected = result;
    if (decl.rejects.length) {
      if (result.kind !== "Result" || result.err.kind !== "Enum") {
        err("E_TYPE", "Decisions require Result<T, E> with a payload-free error enum", decl.returnType.span, ownerId);
        continue;
      }
      const errorType = result.err;
      const en = typeRegistry[typeKey(errorType.moduleName, errorType.name)];
      if (en?.kind !== "EnumDecl" || en.cases.some(c => c.payloadType)) {
        err("E_TYPE", "Decision error cases must be payload-free", decl.returnType.span, ownerId);
        continue;
      }
      expected = result.ok;
      const remaining = new Set(en.cases.map(c => `${en.name}.${c.name}`));
      for (const {caseToken, predicate, span} of decl.rejects) {
        const test = checkPredicate(predicate);
        const error = caseToken.raw;
        const resolved = lookupEnumCase(error);
        if (!resolved || resolved.enumDef !== en || !remaining.delete(error)) {
          err("E_MATCH", `Unexpected or duplicate rejection '${error}' for ${en.name}`, caseToken.span, ownerId);
          continue;
        }
        if (!test) continue;
        const payload: ExprIr = {
          kind: "Construct", ctorKind: "EnumCase", displayName: error, caseName: resolved.caseDef.name,
          enumModule: en.moduleName, enumName: en.name, type: errorType, span: caseToken.span,
        };
        rules.push({error, predicate: test, span, value: {
          kind: "Construct", ctorKind: "Err", displayName: "Err", caseName: "Err", payload, type: result, span,
        }});
      }
      if (remaining.size) {
        err("E_MATCH", `Missing rejection(s): ${[...remaining].join(", ")}`, decl.body.keywordToken.span, ownerId);
      }
    }
    if (change && change.target.raw === (externalModules ? `${moduleName}.${decl.name}` : decl.name)) {
      // Check guards against inputs alone. Only predicates may see the two
      // successful payloads. Keep probe functions out of the application IR.
      const inputs = new Map(env);
      const definitions: { binding: LocalBinding; init: ExprIr; reads: Set<number> }[] = [];
      for (const { name, value } of change.definitions) {
        const reads = new Set<number>();
        const ctx = contractContext(reads);
        if (name.raw === "before" || name.raw === "after") {
          err("E_SCOPE", `Reserved change binding '${name.raw}'`, name.span, ownerId);
          continue;
        }
        if (!checkBinderName(name.raw, name.span, inputs, ctx, "change definition")) continue;
        const res = checkExpr(value, inputs, ctx);
        if (!res || !finalizeCtx(ctx)) continue;
        const type = ctx.unifier.zonk(res.type);
        if (!type) {
          err("E_TYPE", `Cannot infer type for change definition '${name.raw}'`, name.span, ownerId);
          continue;
        }
        const binding = { name: name.raw, varId: nextVarId++, type, span: name.span, used: false, isParam: false };
        inputs.set(name.raw, binding);
        definitions.push({ binding, init: res.ir, reads });
      }
      const paired = new Map(inputs);
      const pairedParams = [...irParams];
      const type = result.kind === "Result" ? result.ok : result;
      const span = change.target.span;
      for (const name of ["before", "after"]) {
        if (env.has(name) || decls.has(name)) {
          err("E_SCOPE", `Change binding '${name}' conflicts with an existing name`, span, ownerId);
        }
        const param = { name, type, varId: nextVarId++, span };
        paired.set(name, { ...param, isParam: true, used: false });
        pairedParams.push(param);
      }
      const probe = (expr: ExprCst | undefined, guard: boolean): FunctionIr | undefined => {
        if (!expr) return;
        const needed = new Set<number>();
        let body = checkPredicate(expr, guard ? inputs : paired, needed);
        if (!body) return;
        // One let per reachable definition, not textual substitution. Keep
        // predicate-only computations behind their guards and visible to the
        // existing boundary generator, which already understands let.
        for (let i = definitions.length - 1; i >= 0; i--) {
          const { binding, init, reads } = definitions[i]!;
          if (!needed.has(binding.varId)) continue;
          reads.forEach(id => needed.add(id));
          body = { kind: "Let", name: binding.name, varId: binding.varId, init, body,
            type: T_BOOL, span: binding.span };
        }
        const fnId = nextFnId++;
        return { name: `$change${fnId}`, fnId, moduleName, ownerId, exported: true,
          params: guard ? irParams : pairedParams, returnType: T_BOOL, requires: [], ensures: [],
          references: [], body, span: expr.span };
      };
      for (const clause of change.clauses) {
        changeProbes.push({ guard: probe(clause.guard, true), predicate: probe(clause.predicate, false) });
      }
      for (const { binding } of definitions) {
        if (!binding.used) {
          err("E_UNUSED_BINDING", `Unused change definition '${binding.name}'`, binding.span, ownerId);
        }
      }
    }
    const bodyRes = checkExpr(decl.body.expr, env, bodyCtx, expected);
    const bodyOk = bodyRes !== null && finalizeCtx(bodyCtx);

    for (const binding of env.values()) {
      if (binding.isParam && !binding.used) {
        warn("E_UNUSED_BINDING", `Unused parameter '${binding.name}' in function '${decl.name}'`, binding.span, ownerId);
      }
    }

    if (bodyOk && bodyRes) {
      let body = bodyRes.ir;
      let decision: FunctionIr["decision"];
      if (rules.length) {
        decision = { rejects: rules.map(({ error, predicate }) => ({ error, predicate })), accept: body };
        body = {
          kind: "Cond", cases: rules, type: result, span: rules[0]!.span,
          elseBranch: {
            kind: "Construct", ctorKind: "Ok", displayName: "Ok", caseName: "Ok",
            payload: body, type: result, span: decl.body.span,
          },
        };
      }
      irFunctions.push({
        fnId: entry.fnId,
        moduleName,
        name: decl.name,
        exported: entry.exported,
        ownerId,
        params: irParams,
        returnType: entry.returnType,
        requires: irRequires,
        ensures: irEnsures,
        body,
        decision,
        references: [...references].sort(),
        span: decl.span,
      });
    }
  }

  // --- Pass 3: Check all `example` assertions ---
  const irExamples: ExampleIr[] = [];
  for (const ex of exampleCsts) {
    const references = new Set<string>();
    const exCtx: CheckCtx = {
      references,
      inContract: false,
      allowResult: false,
      unifier: new TypeUnifier(),
      deferredEqChecks: [],
      deferredZonkNodes: [],
    };
    const res = checkExpr(ex.expr, new Map(), exCtx, T_BOOL);
    if (res && finalizeCtx(exCtx)) {
      irExamples.push({ label: ex.label, references: [...references].sort(), expr: res.ir, span: ex.span });
    }
  }

  const hasErrors = diagnostics.some((d) => d.severity === "error");
  if (hasErrors) {
    return { ir: null, diagnostics };
  }

  return {
    changeProbes: change ? changeProbes : undefined,
    ir: {
      file: cst.file,
      moduleName,
      imports,
      exports: [...exportedNames.keys()],
      records: irRecords,
      enums: irEnums,
      functions: irFunctions,
      examples: irExamples,
      typeRegistry,
    },
    diagnostics,
  };
}
