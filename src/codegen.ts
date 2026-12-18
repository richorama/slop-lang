import type { ByteSpan, LineIndex } from "./diagnostics.js";
import type { BuildProfile } from "./profile.js";
import {
  formatType,
  typeKey,
  type EnumIr,
  type ExprIr,
  type FunctionIr,
  type SlopType,
  type ModuleIr,
  type PatternIr,
  type RecordIr,
} from "./ir.js";
import { SourceMapBuilder } from "./sourcemap.js";

export interface GenerateModuleOptions {
  readonly splitInternal?: boolean;
  readonly includeExamples?: boolean;
  readonly profileCalls?: boolean;
}

export interface GeneratedModule {
  readonly mjs: string;
  readonly map: string;
  readonly dts: string;
  readonly internalMjs?: string;
  readonly internalMap?: string;
}

class CodeWriter {
  private readonly lines: string[] = [""];
  readonly map = new SourceMapBuilder();

  constructor(private readonly lineIndex: LineIndex) {}

  write(text: string): void {
    const parts = text.split("\n");
    this.lines[this.lines.length - 1] += parts[0]!;
    for (let i = 1; i < parts.length; i++) {
      this.lines.push(parts[i]!);
    }
  }

  writeMapped(text: string, span: ByteSpan): void {
    const pos = this.lineIndex.positionAtByte(span.startByte);
    const genLine = this.lines.length - 1;
    const genCol = this.lines[genLine]!.length;
    this.map.addMapping({
      genLine,
      genCol,
      srcLine: pos.line - 1,
      srcCol: pos.utf16Column,
    });
    this.write(text);
  }

  writeln(text = ""): void {
    this.write(text + "\n");
  }

  get totalLines(): number {
    return this.lines.length;
  }

  toString(): string {
    return this.lines.join("\n");
  }
}

function formatLoc(span: ByteSpan, relativeSourcePath: string): string {
  return `{ file: ${JSON.stringify(relativeSourcePath)}, line: ${span.startLine}, column: ${span.startColumn} }`;
}

function safeIdent(raw: string): string {
  // Keep a.b, a-b and a_b distinct even when their local function IDs coincide.
  return raw.replaceAll(".", "$dot$").replaceAll("-", "$dash$");
}

function formatTsPropName(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function formatTsParamName(name: string, idx: number): string {
  const clean = name.replace(/[^A-Za-z0-9_$]/g, "_");
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(clean) && !TS_RESERVED.has(clean)) {
    return clean;
  }
  return `arg${idx}`;
}

const TS_RESERVED = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for",
  "function", "if", "import", "in", "instanceof", "new", "null", "return", "super",
  "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with",
  "yield", "let", "static", "implements", "interface", "package", "private", "protected",
  "public", "await",
]);

function schemaKey(t: SlopType): string {
  switch (t.kind) {
    case "Int":
    case "Bool":
    case "String":
    case "Unit":
    case "ForeignError":
      return t.kind;
    case "Vec":
      return `Vec<${schemaKey(t.element)}>`;
    case "Option":
      return `Option<${schemaKey(t.element)}>`;
    case "Result":
      return `Result<${schemaKey(t.ok)},${schemaKey(t.err)}>`;
    case "Record":
      return `Record:${t.moduleName}.${t.name}`;
    case "Enum":
      return `Enum:${t.moduleName}.${t.name}`;
    case "Fn":
      return `Fn<${formatType(t)}>`;
  }
}

class SchemaTable {
  private readonly keyToVar = new Map<string, string>();
  private readonly decls: string[] = [];
  private nextId = 0;

  constructor(private readonly typeRegistry: Record<string, RecordIr | EnumIr>) {}

  ref(t: SlopType): string {
    const key = schemaKey(t);
    const existing = this.keyToVar.get(key);
    if (existing) return existing;

    let expr: string;
    switch (t.kind) {
      case "Int":
      case "Bool":
      case "String":
      case "Unit":
      case "ForeignError":
        expr = `Object.freeze({ kind: ${JSON.stringify(t.kind)} })`;
        break;
      case "Vec": {
        const elem = this.ref(t.element);
        expr = `Object.freeze({ kind: "Vec", element: ${elem} })`;
        break;
      }
      case "Option": {
        const inner = this.ref(t.element);
        expr = `Object.freeze({ kind: "Option", inner: ${inner} })`;
        break;
      }
      case "Result": {
        const ok = this.ref(t.ok);
        const err = this.ref(t.err);
        expr = `Object.freeze({ kind: "Result", ok: ${ok}, err: ${err} })`;
        break;
      }
      case "Record": {
        const reg = this.typeRegistry[typeKey(t.moduleName, t.name)];
        if (!reg || reg.kind !== "RecordDecl") {
          throw new Error(`Missing record definition in typeRegistry for ${t.moduleName}.${t.name}`);
        }
        const fieldPairs = reg.fields.map(
          (f) => `Object.freeze([${JSON.stringify(f.name)}, ${this.ref(f.type)}])`,
        );
        expr = `Object.freeze({ kind: "Record", fields: Object.freeze([${fieldPairs.join(", ")}]) })`;
        break;
      }
      case "Enum": {
        const reg = this.typeRegistry[typeKey(t.moduleName, t.name)];
        if (!reg || reg.kind !== "EnumDecl") {
          throw new Error(`Missing enum definition in typeRegistry for ${t.moduleName}.${t.name}`);
        }
        const caseProps = reg.cases.map((c) => {
          const val = c.payloadType ? this.ref(c.payloadType) : "null";
          return `${JSON.stringify(c.name)}: ${val}`;
        });
        expr = `Object.freeze({ kind: "Enum", cases: Object.freeze(Object.assign(Object.create(null), { ${caseProps.join(", ")} })) })`;
        break;
      }
      case "Fn":
        throw new Error("Fn types cannot have runtime boundary/equality schemas");
    }

    const varName = `__s_${this.nextId++}`;
    this.keyToVar.set(key, varName);
    this.decls.push(`const ${varName} = ${expr};`);
    return varName;
  }

  emitDecls(): string[] {
    return this.decls;
  }
}

interface EmitContext {
  readonly moduleName: string;
  readonly relSrc: string;
  readonly schemas: SchemaTable;
  nextMatchTmp: number;
  readonly externalFnImports: Map<string, Set<number>>;
}

function registerExternalFn(ctx: EmitContext, moduleName: string, fnId: number): string {
  let set = ctx.externalFnImports.get(moduleName);
  if (!set) {
    set = new Set();
    ctx.externalFnImports.set(moduleName, set);
  }
  set.add(fnId);
  return `__ext_${safeIdent(moduleName)}_${fnId}`;
}

function emitPatternCondition(pat: PatternIr, access: string): string {
  switch (pat.kind) {
    case "WildcardPat":
    case "BindPat":
      return "true";
    case "BoolPat":
      return `(${access} === ${pat.value ? "true" : "false"})`;
    case "CtorPat": {
      const tagCheck = `(${access}.tag === ${JSON.stringify(pat.caseName)})`;
      if (!pat.payload) return tagCheck;
      const innerAccess = pat.ctorKind === "Err" ? `${access}.error` : `${access}.value`;
      const innerCond = emitPatternCondition(pat.payload, innerAccess);
      return innerCond === "true" ? tagCheck : `(${tagCheck} && ${innerCond})`;
    }
  }
}

function collectPatternBindings(
  pat: PatternIr,
  access: string,
  out: Array<{ varId: number; access: string }>,
): void {
  switch (pat.kind) {
    case "WildcardPat":
    case "BoolPat":
      return;
    case "BindPat":
      out.push({ varId: pat.varId, access });
      return;
    case "CtorPat":
      if (pat.payload) {
        const innerAccess = pat.ctorKind === "Err" ? `${access}.error` : `${access}.value`;
        collectPatternBindings(pat.payload, innerAccess, out);
      }
      return;
  }
}

// Eager primitives with the uniform (budget, ...args, owner, location) ABI.
const runtimeHelpers = {
  "int-abs": "intAbs", "int-min": "intMin", "int-max": "intMax", "int-sqrt": "intSqrt",
  "int-to-string": "intToString", "string-join": "strJoin", "string-split": "strSplit",
  "string-segments": "strSegments", "string-length": "strLen",
  "string-utf8-length": "strUtf8Len", "string-append": "strAppend",
  length: "vecLen", at: "vecAt", "vec-push": "vecPush", "vec-concat": "vecConcat",
  "vec-flatten": "vecFlatten", "vec-slice": "vecSlice",
  map: "vecMap", filter: "vecFilter", "filter-map": "vecFilterMap", fold: "vecFold", "vec-scan": "vecScan",
} as const;

function emitExpr(w: CodeWriter, expr: ExprIr, ownerIdJson: string, ctx: EmitContext): void {
  const loc = formatLoc(expr.span, ctx.relSrc);
  switch (expr.kind) {
    case "IntLit": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), ${expr.value}n)`, expr.span);
      return;
    }
    case "BoolLit": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), ${expr.value ? "true" : "false"})`, expr.span);
      return;
    }
    case "StringLit": {
      w.writeMapped(
        `(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __rt.makeStr(${JSON.stringify(expr.value)}, ${expr.scalarCount}, __b))`,
        expr.span,
      );
      return;
    }
    case "UnitLit": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __rt.UNIT)`, expr.span);
      return;
    }
    case "VarRef": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __g_v_${expr.varId})`, expr.span);
      return;
    }
    case "FnRef": {
      const fnExpr =
        expr.moduleName === ctx.moduleName
          ? `__g_fn_${expr.fnId}`
          : registerExternalFn(ctx, expr.moduleName, expr.fnId);
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), ${fnExpr})`, expr.span);
      return;
    }
    case "ResultRef": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __g_res)`, expr.span);
      return;
    }
    case "Vector": {
      w.writeMapped(
        `(__rt.preflightVecLen(__b, ${expr.elements.length}, ${ownerIdJson}, ${loc}), [`,
        expr.span,
      );
      for (let i = 0; i < expr.elements.length; i++) {
        if (i > 0) w.write(", ");
        emitExpr(w, expr.elements[i]!, ownerIdJson, ctx);
      }
      w.write("])");
      return;
    }
    case "Construct": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), `, expr.span);
      if (!expr.payload) {
        w.write(`{ tag: ${JSON.stringify(expr.caseName)} })`);
      } else {
        const prop = expr.ctorKind === "Err" ? "error" : "value";
        w.write(`{ tag: ${JSON.stringify(expr.caseName)}, ${prop}: `);
        emitExpr(w, expr.payload, ownerIdJson, ctx);
        w.write(" })");
      }
      return;
    }
    case "RecordInit": {
      w.writeMapped(`__rt.makeRecord(__b, [`, expr.span);
      for (let i = 0; i < expr.fields.length; i++) {
        if (i > 0) w.write(", ");
        const f = expr.fields[i]!;
        w.write(`[${JSON.stringify(f.name)}, `);
        emitExpr(w, f.value, ownerIdJson, ctx);
        w.write("]");
      }
      w.write(`], ${ownerIdJson}, ${loc})`);
      return;
    }
    case "Field": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), (`, expr.span);
      emitExpr(w, expr.target, ownerIdJson, ctx);
      w.write(`)[${JSON.stringify(expr.fieldName)}])`);
      return;
    }
    case "With": {
      w.writeMapped(`__rt.updateRecord(__b, `, expr.span);
      emitExpr(w, expr.target, ownerIdJson, ctx);
      w.write(", [");
      for (let i = 0; i < expr.updates.length; i++) {
        if (i > 0) w.write(", ");
        const u = expr.updates[i]!;
        w.write(`[${JSON.stringify(u.name)}, `);
        emitExpr(w, u.value, ownerIdJson, ctx);
        w.write("]");
      }
      w.write(`], ${ownerIdJson}, ${loc})`);
      return;
    }
    case "Let": {
      w.writeMapped(`((__g_v_${expr.varId}) => `, expr.span);
      emitExpr(w, expr.body, ownerIdJson, ctx);
      w.write(`)((__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), `);
      emitExpr(w, expr.init, ownerIdJson, ctx);
      w.write("))");
      return;
    }
    case "If": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), (`, expr.span);
      emitExpr(w, expr.condition, ownerIdJson, ctx);
      w.write(") ? (");
      emitExpr(w, expr.thenBranch, ownerIdJson, ctx);
      w.write(") : (");
      emitExpr(w, expr.elseBranch, ownerIdJson, ctx);
      w.write("))");
      return;
    }
    case "Cond": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), `, expr.span);
      for (let i = 0; i < expr.cases.length; i++) {
        const c = expr.cases[i]!;
        w.write("(");
        emitExpr(w, c.predicate, ownerIdJson, ctx);
        w.write(") ? (");
        emitExpr(w, c.value, ownerIdJson, ctx);
        w.write(") : (");
      }
      emitExpr(w, expr.elseBranch, ownerIdJson, ctx);
      for (let i = 0; i < expr.cases.length; i++) {
        w.write(")");
      }
      w.write(")");
      return;
    }
    case "Match": {
      const tmp = `__g_m_${ctx.nextMatchTmp++}`;
      w.writeMapped(`((${tmp}) => { `, expr.span);
      for (let i = 0; i < expr.arms.length; i++) {
        const arm = expr.arms[i]!;
        const cond = emitPatternCondition(arm.pattern, tmp);
        const bindings: Array<{ varId: number; access: string }> = [];
        collectPatternBindings(arm.pattern, tmp, bindings);
        w.write(`if (${cond}) { `);
        for (const b of bindings) {
          w.write(`const __g_v_${b.varId} = ${b.access}; `);
        }
        w.write("return ");
        emitExpr(w, arm.body, ownerIdJson, ctx);
        w.write("; } ");
      }
      w.write(
        `throw new __rt.SlopFailure("RuntimeFailure", "X_INVARIANT", ${ownerIdJson}, ${loc}, "non-exhaustive match"); })((__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), `,
      );
      emitExpr(w, expr.subject, ownerIdJson, ctx);
      w.write("))");
      return;
    }
    case "Fn": {
      const params = ["__b", ...expr.params.map((p) => `__g_v_${p.varId}`)].join(", ");
      w.writeMapped(
        `(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), (${params}) => { __rt.enterCall(__b, ${ownerIdJson}, ${loc}); try { return `,
        expr.span,
      );
      emitExpr(w, expr.body, ownerIdJson, ctx);
      w.write("; } finally { __rt.exitCall(__b); } })");
      return;
    }
    case "UserCall": {
      const fnExpr =
        expr.moduleName === ctx.moduleName
          ? `__g_fn_${expr.fnId}`
          : registerExternalFn(ctx, expr.moduleName, expr.fnId);
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), ${fnExpr}(__b`, expr.span);
      for (const arg of expr.args) {
        w.write(", ");
        emitExpr(w, arg, ownerIdJson, ctx);
      }
      w.write("))");
      return;
    }
    case "IndirectCall": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), (`, expr.span);
      emitExpr(w, expr.callee, ownerIdJson, ctx);
      w.write(")(__b");
      for (const arg of expr.args) {
        w.write(", ");
        emitExpr(w, arg, ownerIdJson, ctx);
      }
      w.write("))");
      return;
    }
    case "PrimCall": {
      const { op, args } = expr;
      if (op === "and" || op === "or") {
        const jsOp = op === "and" ? " && " : " || ";
        w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), (`, expr.span);
        for (let i = 0; i < args.length; i++) {
          if (i > 0) w.write(jsOp);
          w.write("(");
          emitExpr(w, args[i]!, ownerIdJson, ctx);
          w.write(")");
        }
        w.write("))");
        return;
      }
      if (op === "not") {
        w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), !(`, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, ctx);
        w.write("))");
        return;
      }
      if (op === "+") {
        w.writeMapped(`__rt.intAdd(__b, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, ctx);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, ctx);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "-") {
        if (args.length === 1) {
          w.writeMapped(`__rt.intNeg(__b, `, expr.span);
          emitExpr(w, args[0]!, ownerIdJson, ctx);
          w.write(`, ${ownerIdJson}, ${loc})`);
        } else {
          w.writeMapped(`__rt.intSub(__b, `, expr.span);
          emitExpr(w, args[0]!, ownerIdJson, ctx);
          w.write(", ");
          emitExpr(w, args[1]!, ownerIdJson, ctx);
          w.write(`, ${ownerIdJson}, ${loc})`);
        }
        return;
      }
      if (op === "*") {
        w.writeMapped(`__rt.intMul(__b, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, ctx);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, ctx);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "div" || op === "rem") {
        const helper = op === "div" ? "intDiv" : "intRem";
        w.writeMapped(`__rt.${helper}(__b, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, ctx);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, ctx);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "<" || op === "<=" || op === ">" || op === ">=") {
        w.writeMapped(`__rt.intCmp(__b, ${JSON.stringify(op)}, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, ctx);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, ctx);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "=" || op === "!=") {
        const operandType = args[0]!.type;
        if (operandType.kind === "Int" || operandType.kind === "Bool" || operandType.kind === "String") {
          const helper =
            operandType.kind === "Int" ? "intCmp" : operandType.kind === "Bool" ? "boolEq" : "strEq";
          w.writeMapped(`__rt.${helper}(__b, ${JSON.stringify(op)}, `, expr.span);
          emitExpr(w, args[0]!, ownerIdJson, ctx);
          w.write(", ");
          emitExpr(w, args[1]!, ownerIdJson, ctx);
          w.write(`, ${ownerIdJson}, ${loc})`);
        } else {
          const schemaVar = ctx.schemas.ref(operandType);
          w.writeMapped(`__rt.structEq(__b, ${schemaVar}, ${JSON.stringify(op)}, `, expr.span);
          emitExpr(w, args[0]!, ownerIdJson, ctx);
          w.write(", ");
          emitExpr(w, args[1]!, ownerIdJson, ctx);
          w.write(`, ${ownerIdJson}, ${loc})`);
        }
        return;
      }
      const helper = runtimeHelpers[op];
      w.writeMapped(`__rt.${helper}(__b`, expr.span);
      for (const arg of args) {
        w.write(", ");
        emitExpr(w, arg, ownerIdJson, ctx);
      }
      w.write(`, ${ownerIdJson}, ${loc})`);
      return;
    }
  }
}

function emitDefn(
  w: CodeWriter,
  defn: FunctionIr,
  ctx: EmitContext,
  exportFn: boolean,
): void {
  const ownerIdJson = JSON.stringify(defn.ownerId ?? null);
  const fnLoc = formatLoc(defn.span, ctx.relSrc);
  const paramList = ["__b", ...defn.params.map((p) => `__g_v_${p.varId}`)].join(", ");

  w.writeMapped(`${exportFn ? "export " : ""}function __g_fn_${defn.fnId}(${paramList}) {`, defn.span);
  w.writeln();
  w.writeln(`  __rt.enterCall(__b, ${ownerIdJson}, ${fnLoc});`);
  w.writeln("  try {");

  for (const req of defn.requires) {
    const reqLoc = formatLoc(req.span, ctx.relSrc);
    w.write("    if (!(");
    emitExpr(w, req, ownerIdJson, ctx);
    w.write(")) ");
    w.writeMapped(`throw __rt.contractFailure("C_REQUIRES", ${ownerIdJson}, ${reqLoc});`, req.span);
    w.writeln();
  }

  w.write("    const __g_res = ");
  emitExpr(w, defn.body, ownerIdJson, ctx);
  w.writeln(";");

  for (const ens of defn.ensures) {
    const ensLoc = formatLoc(ens.span, ctx.relSrc);
    w.write("    if (!(");
    emitExpr(w, ens, ownerIdJson, ctx);
    w.write(")) ");
    w.writeMapped(`throw __rt.contractFailure("C_ENSURES", ${ownerIdJson}, ${ensLoc});`, ens.span);
    w.writeln();
  }

  w.writeln("    return __g_res;");
  w.writeln("  } finally {");
  w.writeln("    __rt.exitCall(__b);");
  w.writeln("  }");
  w.writeln("}");
  w.writeln();
}

function profileConstJs(profile: BuildProfile): string {
  return `const __profile = Object.freeze(${JSON.stringify({
    maxFuel: profile.maxFuel,
    maxCallDepth: profile.maxCallDepth,
    maxIntBits: profile.maxIntBits,
    maxStringScalars: profile.maxStringScalars,
    maxVectorLength: profile.maxVectorLength,
    maxTraversalDepth: profile.maxTraversalDepth,
    maxTraversalNodes: profile.maxTraversalNodes,
  })});`;
}

function emitExamplesExport(w: CodeWriter, ir: ModuleIr, ctx: EmitContext): void {
  w.writeln("export const __slopExamples = Object.freeze([");
  for (const ex of ir.examples) {
    const exLoc = formatLoc(ex.span, ctx.relSrc);
    w.writeln("  Object.freeze({");
    w.writeln(`    label: ${JSON.stringify(ex.label)},`);
    w.writeln(`    location: ${exLoc},`);
    w.write("    run: (trace) => { const __b = __rt.createBudget(__profile, trace); return ");
    emitExpr(w, ex.expr, "null", ctx);
    w.writeln("; },");
    w.writeln("  }),");
  }
  w.writeln("]);");
}

function emitFacadeEntries(
  w: CodeWriter,
  ir: ModuleIr,
  exportedFunctions: FunctionIr[],
  schemas: SchemaTable,
  relSrc: string,
  traced = false,
): void {
  const entries = traced ? "__profileEntries" : "__facade";
  const args = traced ? "__args" : "arguments";
  w.writeln(`const ${entries} = {};`);
  for (const defn of exportedFunctions) {
    const ownerIdJson = JSON.stringify(defn.ownerId ?? null);
    const fnLoc = formatLoc(defn.span, relSrc);
    const paramSchemas = defn.params.map((p) => schemas.ref(p.type));
    const retSchema = schemas.ref(defn.returnType);

    w.writeln(`__rt.defineFacadeEntry(${entries}, ${JSON.stringify(defn.name)}, async function (${traced ? "__trace, __args" : ""}) {`);
    w.writeln(`  __rt.checkArity(${args}.length, ${defn.params.length}, ${ownerIdJson}, ${fnLoc});`);
    w.writeln(`  const __b = __rt.createBudget(__profile${traced ? ", __trace" : ""});`);
    if (defn.params.length > 0) {
      w.writeln(`  const __bs = __rt.createBoundaryState();`);
    }
    const argNames: string[] = [];
    for (let i = 0; i < defn.params.length; i++) {
      w.writeln(
        `  const __a${i} = __rt.validateInput(__b, ${paramSchemas[i]}, ${args}[${i}], ${ownerIdJson}, ${fnLoc}, __bs);`,
      );
      argNames.push(`__a${i}`);
    }
    const callArgs = ["__b", ...argNames].join(", ");
    if (traced) w.writeln(`  __trace.phase = "execution";`);
    w.writeln(`  const __out = __g_fn_${defn.fnId}(${callArgs});`);
    if (traced) w.writeln(`  __trace.phase = "output";`);
    w.writeln(`  return __rt.exportOutput(__b, ${retSchema}, __out, ${ownerIdJson}, ${fnLoc});`);
    w.writeln("});");
  }
  w.writeln(`export const ${traced ? "__slopProfile" : "slop"} = Object.freeze(${entries});`);
}

function generateDts(ir: ModuleIr): string {
  const exportedSet = new Set(ir.exports);
  const externalImports = new Map<string, Set<string>>();
  const usedRuntimeTypes = new Set<string>();

  const tsType = (t: SlopType): string => {
    switch (t.kind) {
      case "Int":
        return "bigint";
      case "Bool":
        return "boolean";
      case "String":
        return "string";
      case "Unit":
        usedRuntimeTypes.add("SlopUnit");
        return "SlopUnit";
      case "ForeignError":
        usedRuntimeTypes.add("SlopForeignError");
        return "SlopForeignError";
      case "Vec":
        return `readonly (${tsType(t.element)})[]`;
      case "Option":
        usedRuntimeTypes.add("SlopOption");
        return `SlopOption<${tsType(t.element)}>`;
      case "Result":
        usedRuntimeTypes.add("SlopResult");
        return `SlopResult<${tsType(t.ok)}, ${tsType(t.err)}>`;
      case "Record":
      case "Enum":
        if (t.moduleName === ir.moduleName) {
          return t.name;
        }
        {
          let set = externalImports.get(t.moduleName);
          if (!set) {
            set = new Set();
            externalImports.set(t.moduleName, set);
          }
          set.add(t.name);
          return `__imp_${safeIdent(t.moduleName)}_${t.name}`;
        }
      case "Fn":
        throw new Error("Fn type cannot appear in exported .d.mts facade");
    }
  };

  const bodyLines: string[] = [];

  for (const rec of ir.records) {
    if (!exportedSet.has(rec.name)) continue;
    bodyLines.push(`export interface ${rec.name} {`);
    for (const f of rec.fields) {
      bodyLines.push(`  readonly ${formatTsPropName(f.name)}: ${tsType(f.type)};`);
    }
    bodyLines.push("}");
    bodyLines.push("");
  }

  for (const en of ir.enums) {
    if (!exportedSet.has(en.name)) continue;
    const members = en.cases.map((c) =>
      c.payloadType
        ? `{ readonly tag: ${JSON.stringify(c.name)}; readonly value: ${tsType(c.payloadType)} }`
        : `{ readonly tag: ${JSON.stringify(c.name)} }`,
    );
    bodyLines.push(`export type ${en.name} = ${members.join(" | ")};`);
    bodyLines.push("");
  }

  const fnByName = new Map(ir.functions.map((f) => [f.name, f]));
  bodyLines.push("export interface SlopModuleFacade {");
  for (const expName of ir.exports) {
    const defn = fnByName.get(expName);
    if (!defn) continue;
    const params = defn.params
      .map((p, idx) => `${formatTsParamName(p.name, idx)}: ${tsType(p.type)}`)
      .join(", ");
    bodyLines.push(
      `  readonly ${formatTsPropName(defn.name)}: (${params}) => Promise<${tsType(defn.returnType)}>;`,
    );
  }
  bodyLines.push("}");
  bodyLines.push("");
  bodyLines.push("export declare const slop: Readonly<SlopModuleFacade>;");
  bodyLines.push("");

  const headerLines: string[] = [
    `// Generated by slop-lang Stage 2 compiler for module "${ir.moduleName}".`,
    `export type { SlopFailure, SlopFailureCategory, SlopFailureCode, SlopLocation } from "./slop-runtime.mjs";`,
  ];
  if (usedRuntimeTypes.size > 0) {
    const sorted = [...usedRuntimeTypes].sort();
    headerLines.push(`import type { ${sorted.join(", ")} } from "./slop-runtime.mjs";`);
  }
  const sortedExtMods = [...externalImports.keys()].sort();
  for (const modName of sortedExtMods) {
    const names = [...externalImports.get(modName)!].sort();
    const specifiers = names.map((n) => `${n} as __imp_${safeIdent(modName)}_${n}`);
    headerLines.push(`import type { ${specifiers.join(", ")} } from "./${modName}.mjs";`);
  }
  headerLines.push("");

  return [...headerLines, ...bodyLines].join("\n");
}

export function generateModule(
  ir: ModuleIr,
  lineIndex: LineIndex,
  profile: BuildProfile,
  relativeSourcePath: string,
  options: GenerateModuleOptions = {},
): GeneratedModule {
  const jsFile = `${ir.moduleName}.mjs`;
  const mapFile = `${ir.moduleName}.mjs.map`;
  const splitInternal = options.splitInternal ?? false;
  const includeExamples = options.includeExamples ?? false;

  const fnByName = new Map(ir.functions.map((f) => [f.name, f]));
  const exportedFunctions: FunctionIr[] = [];
  for (const expName of ir.exports) {
    const defn = fnByName.get(expName);
    if (defn) exportedFunctions.push(defn);
  }

  const dts = generateDts(ir);

  if (splitInternal) {
    // Emit <mod>.internal.mjs containing all defns (exported for sibling slop-lang modules) + optional examples
    const internalJsFile = `${ir.moduleName}.internal.mjs`;
    const internalMapFile = `${ir.moduleName}.internal.mjs.map`;
    const schemas = new SchemaTable(ir.typeRegistry);
    const bodyWriter = new CodeWriter(lineIndex);
    const ctx: EmitContext = {
      moduleName: ir.moduleName,
      relSrc: relativeSourcePath,
      schemas,
      nextMatchTmp: 0,
      externalFnImports: new Map(),
    };

    for (const defn of ir.functions) {
      emitDefn(bodyWriter, defn, ctx, true);
    }
    if (includeExamples) {
      emitExamplesExport(bodyWriter, ir, ctx);
    }

    // Build header lines BEFORE bodyWriter so line offsets in source map stay exact!
    // Wait: to keep source map line numbers exact, write header + schemas + body into ONE CodeWriter!
    // First pass collected externalFnImports and schemas; now emit cleanly in one writer with exact mappings!
    const internalW = new CodeWriter(lineIndex);
    internalW.writeln(`// Generated internal module by slop-lang Stage 2 compiler for "${ir.moduleName}".`);
    internalW.writeln(`import * as __rt from "./slop-runtime.mjs";`);
    for (const depMod of [...ctx.externalFnImports.keys()].sort()) {
      const fnIds = [...ctx.externalFnImports.get(depMod)!].sort((a, b) => a - b);
      const specs = fnIds.map((id) => `__g_fn_${id} as __ext_${safeIdent(depMod)}_${id}`);
      internalW.writeln(`import { ${specs.join(", ")} } from "./${depMod}.internal.mjs";`);
    }
    internalW.writeln();
    if (includeExamples) {
      internalW.writeln(profileConstJs(profile));
      internalW.writeln();
    }
    for (const sDecl of schemas.emitDecls()) {
      internalW.writeln(sDecl);
    }
    if (schemas.emitDecls().length > 0) internalW.writeln();

    const ctx2: EmitContext = {
      moduleName: ir.moduleName,
      relSrc: relativeSourcePath,
      schemas,
      nextMatchTmp: 0,
      externalFnImports: new Map(),
    };
    for (const defn of ir.functions) {
      emitDefn(internalW, defn, ctx2, true);
    }
    if (includeExamples) {
      emitExamplesExport(internalW, ir, ctx2);
    }
    internalW.write(`//# sourceMappingURL=${internalMapFile}\n`);

    // Public facade <mod>.mjs exports ONLY `slop`!
    const facadeSchemas = new SchemaTable(ir.typeRegistry);
    for (const defn of exportedFunctions) {
      for (const p of defn.params) facadeSchemas.ref(p.type);
      facadeSchemas.ref(defn.returnType);
    }
    const facadeW = new CodeWriter(lineIndex);
    facadeW.writeln(`// Generated by slop-lang Stage 2 compiler for module "${ir.moduleName}".`);
    facadeW.writeln(`import * as __rt from "./slop-runtime.mjs";`);
    if (exportedFunctions.length > 0) {
      const specs = exportedFunctions.map((f) => `__g_fn_${f.fnId}`);
      facadeW.writeln(`import { ${specs.join(", ")} } from "./${internalJsFile}";`);
    }
    facadeW.writeln();
    facadeW.writeln(profileConstJs(profile));
    facadeW.writeln();
    for (const sDecl of facadeSchemas.emitDecls()) {
      facadeW.writeln(sDecl);
    }
    if (facadeSchemas.emitDecls().length > 0) facadeW.writeln();
    emitFacadeEntries(facadeW, ir, exportedFunctions, facadeSchemas, relativeSourcePath);
    if (options.profileCalls) emitFacadeEntries(facadeW, ir, exportedFunctions, facadeSchemas, relativeSourcePath, true);
    facadeW.write(`//# sourceMappingURL=${mapFile}\n`);

    return {
      mjs: facadeW.toString(),
      map: facadeW.map.toJson(jsFile, relativeSourcePath, facadeW.totalLines),
      dts,
      internalMjs: internalW.toString(),
      internalMap: internalW.map.toJson(internalJsFile, relativeSourcePath, internalW.totalLines),
    };
  }

  // Single-file mode: pre-collect schemas so schema declarations sit above functions without shifting source-map lines
  const schemas = new SchemaTable(ir.typeRegistry);
  for (const defn of exportedFunctions) {
    for (const p of defn.params) schemas.ref(p.type);
    schemas.ref(defn.returnType);
  }
  // Dry-run expressions to register any structural-equality schemas
  const dryW = new CodeWriter(lineIndex);
  const dryCtx: EmitContext = {
    moduleName: ir.moduleName,
    relSrc: relativeSourcePath,
    schemas,
    nextMatchTmp: 0,
    externalFnImports: new Map(),
  };
  for (const defn of ir.functions) {
    emitDefn(dryW, defn, dryCtx, false);
  }
  if (includeExamples) {
    emitExamplesExport(dryW, ir, dryCtx);
  }

  const w = new CodeWriter(lineIndex);
  w.writeln(`// Generated by slop-lang Stage 2 compiler for module "${ir.moduleName}".`);
  w.writeln(`import * as __rt from "./slop-runtime.mjs";`);
  w.writeln();
  w.writeln(profileConstJs(profile));
  w.writeln();
  for (const sDecl of schemas.emitDecls()) {
    w.writeln(sDecl);
  }
  if (schemas.emitDecls().length > 0) w.writeln();

  const ctx: EmitContext = {
    moduleName: ir.moduleName,
    relSrc: relativeSourcePath,
    schemas,
    nextMatchTmp: 0,
    externalFnImports: new Map(),
  };
  for (const defn of ir.functions) {
    emitDefn(w, defn, ctx, false);
  }
  emitFacadeEntries(w, ir, exportedFunctions, schemas, relativeSourcePath);
  if (options.profileCalls) emitFacadeEntries(w, ir, exportedFunctions, schemas, relativeSourcePath, true);
  if (includeExamples) {
    w.writeln();
    emitExamplesExport(w, ir, ctx);
  }
  w.write(`//# sourceMappingURL=${mapFile}\n`);

  return {
    mjs: w.toString(),
    map: w.map.toJson(jsFile, relativeSourcePath, w.totalLines),
    dts,
  };
}
