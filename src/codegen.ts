import type { ByteSpan, LineIndex } from "./diagnostics.js";
import type { BuildProfile } from "./profile.js";
import type { FunctionIr, ExprIr, ModuleIr, ScalarType } from "./ir.js";
import { SourceMapBuilder } from "./sourcemap.js";

export interface GeneratedModule {
  readonly mjs: string;
  readonly map: string;
  readonly dts: string;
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

function tsType(t: ScalarType): string {
  switch (t) {
    case "Int":
      return "bigint";
    case "Bool":
      return "boolean";
    case "String":
      return "string";
  }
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

function emitExpr(
  w: CodeWriter,
  expr: ExprIr,
  ownerIdJson: string,
  relSrc: string,
): void {
  const loc = formatLoc(expr.span, relSrc);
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
        `(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __rt.makeStr(${JSON.stringify(expr.value)}, ${expr.scalarCount}))`,
        expr.span,
      );
      return;
    }
    case "VarRef": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __g_v_${expr.varId})`, expr.span);
      return;
    }
    case "ResultRef": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __g_res)`, expr.span);
      return;
    }
    case "Let": {
      w.writeMapped(`((__g_v_${expr.varId}) => `, expr.span);
      emitExpr(w, expr.body, ownerIdJson, relSrc);
      w.write(`)((__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), `);
      emitExpr(w, expr.init, ownerIdJson, relSrc);
      w.write("))");
      return;
    }
    case "If": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), (`, expr.span);
      emitExpr(w, expr.condition, ownerIdJson, relSrc);
      w.write(") ? (");
      emitExpr(w, expr.thenBranch, ownerIdJson, relSrc);
      w.write(") : (");
      emitExpr(w, expr.elseBranch, ownerIdJson, relSrc);
      w.write("))");
      return;
    }
    case "UserCall": {
      w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), __g_fn_${expr.fnId}(__b`, expr.span);
      for (const arg of expr.args) {
        w.write(", ");
        emitExpr(w, arg, ownerIdJson, relSrc);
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
          emitExpr(w, args[i]!, ownerIdJson, relSrc);
          w.write(")");
        }
        w.write("))");
        return;
      }
      if (op === "not") {
        w.writeMapped(`(__rt.chargeFuel(__b, 1, ${ownerIdJson}, ${loc}), !(`, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, relSrc);
        w.write("))");
        return;
      }
      if (op === "+") {
        w.writeMapped(`__rt.intAdd(__b, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, relSrc);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, relSrc);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "-") {
        if (args.length === 1) {
          w.writeMapped(`__rt.intNeg(__b, `, expr.span);
          emitExpr(w, args[0]!, ownerIdJson, relSrc);
          w.write(`, ${ownerIdJson}, ${loc})`);
        } else {
          w.writeMapped(`__rt.intSub(__b, `, expr.span);
          emitExpr(w, args[0]!, ownerIdJson, relSrc);
          w.write(", ");
          emitExpr(w, args[1]!, ownerIdJson, relSrc);
          w.write(`, ${ownerIdJson}, ${loc})`);
        }
        return;
      }
      if (op === "*") {
        w.writeMapped(`__rt.intMul(__b, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, relSrc);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, relSrc);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "<" || op === "<=" || op === ">" || op === ">=") {
        w.writeMapped(`__rt.intCmp(__b, ${JSON.stringify(op)}, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, relSrc);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, relSrc);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "=" || op === "!=") {
        const operandType = args[0]!.type;
        const helper =
          operandType === "Int" ? "intCmp" : operandType === "Bool" ? "boolEq" : "strEq";
        w.writeMapped(`__rt.${helper}(__b, ${JSON.stringify(op)}, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, relSrc);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, relSrc);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "string-length") {
        w.writeMapped(`__rt.strLen(__b, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, relSrc);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
      if (op === "string-append") {
        w.writeMapped(`__rt.strAppend(__b, `, expr.span);
        emitExpr(w, args[0]!, ownerIdJson, relSrc);
        w.write(", ");
        emitExpr(w, args[1]!, ownerIdJson, relSrc);
        w.write(`, ${ownerIdJson}, ${loc})`);
        return;
      }
    }
  }
}

function emitDefn(w: CodeWriter, defn: FunctionIr, relSrc: string): void {
  const ownerIdJson = JSON.stringify(defn.ownerId ?? null);
  const fnLoc = formatLoc(defn.span, relSrc);
  const paramList = ["__b", ...defn.params.map((p) => `__g_v_${p.varId}`)].join(", ");

  w.writeMapped(`function __g_fn_${defn.fnId}(${paramList}) {`, defn.span);
  w.writeln();
  w.writeln(`  __rt.enterCall(__b, ${ownerIdJson}, ${fnLoc});`);
  w.writeln("  try {");

  for (const req of defn.requires) {
    const reqLoc = formatLoc(req.span, relSrc);
    w.write("    if (!(");
    emitExpr(w, req, ownerIdJson, relSrc);
    w.write(")) ");
    w.writeMapped(`throw __rt.contractFailure("C_REQUIRES", ${ownerIdJson}, ${reqLoc});`, req.span);
    w.writeln();
  }

  w.write("    const __g_res = ");
  emitExpr(w, defn.body, ownerIdJson, relSrc);
  w.writeln(";");

  for (const ens of defn.ensures) {
    const ensLoc = formatLoc(ens.span, relSrc);
    w.write("    if (!(");
    emitExpr(w, ens, ownerIdJson, relSrc);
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

export function generateModule(
  ir: ModuleIr,
  lineIndex: LineIndex,
  profile: BuildProfile,
  relativeSourcePath: string,
): GeneratedModule {
  const jsFile = `${ir.moduleName}.mjs`;
  const mapFile = `${ir.moduleName}.mjs.map`;
  const w = new CodeWriter(lineIndex);

  w.writeln(`// Generated by Graft Stage 1 compiler for module "${ir.moduleName}".`);
  w.writeln(`import * as __rt from "./graft-runtime.mjs";`);
  w.writeln();
  w.writeln(
    `const __profile = Object.freeze(${JSON.stringify({
      maxFuel: profile.maxFuel,
      maxCallDepth: profile.maxCallDepth,
      maxIntBits: profile.maxIntBits,
      maxStringScalars: profile.maxStringScalars,
    })});`,
  );
  w.writeln();

  for (const defn of ir.functions) {
    emitDefn(w, defn, relativeSourcePath);
  }

  w.writeln("const __facade = {};");
  const defnByName = new Map(ir.functions.map((d) => [d.name, d]));
  for (const expName of ir.exports) {
    const defn = defnByName.get(expName)!;
    const ownerIdJson = JSON.stringify(defn.ownerId ?? null);
    const fnLoc = formatLoc(defn.span, relativeSourcePath);
    w.writeln(`__rt.defineFacadeEntry(__facade, ${JSON.stringify(defn.name)}, async function () {`);
    w.writeln(`  __rt.checkArity(arguments.length, ${defn.params.length}, ${ownerIdJson}, ${fnLoc});`);
    w.writeln(`  const __b = __rt.createBudget(__profile);`);
    const argNames: string[] = [];
    for (let i = 0; i < defn.params.length; i++) {
      const p = defn.params[i]!;
      const validator =
        p.type === "Int"
          ? "validateIntInput"
          : p.type === "Bool"
            ? "validateBoolInput"
            : "validateStringInput";
      w.writeln(`  const __a${i} = __rt.${validator}(__b, arguments[${i}], ${ownerIdJson}, ${fnLoc});`);
      argNames.push(`__a${i}`);
    }
    const callArgs = ["__b", ...argNames].join(", ");
    w.writeln(`  const __out = __g_fn_${defn.fnId}(${callArgs});`);
    if (defn.returnType === "String") {
      w.writeln("  return __rt.unwrapStr(__out);");
    } else {
      w.writeln("  return __out;");
    }
    w.writeln("});");
  }
  w.writeln("export const graft = Object.freeze(__facade);");
  w.write(`//# sourceMappingURL=${mapFile}\n`);

  const mjs = w.toString();
  const map = w.map.toJson(jsFile, relativeSourcePath, w.totalLines);

  // Generate .d.mts
  const dtsLines: string[] = [
    `// Generated by Graft Stage 1 compiler for module "${ir.moduleName}".`,
    `export type { GraftFailure, GraftFailureCategory, GraftFailureCode, GraftLocation } from "./graft-runtime.mjs";`,
    "",
    "export interface GraftModuleFacade {",
  ];
  for (const expName of ir.exports) {
    const defn = defnByName.get(expName)!;
    const params = defn.params
      .map((p, idx) => `${formatTsParamName(p.name, idx)}: ${tsType(p.type)}`)
      .join(", ");
    dtsLines.push(`  readonly ${formatTsPropName(defn.name)}: (${params}) => Promise<${tsType(defn.returnType)}>;`);
  }
  dtsLines.push("}");
  dtsLines.push("");
  dtsLines.push("export declare const graft: Readonly<GraftModuleFacade>;");
  dtsLines.push("");

  return { mjs, map, dts: dtsLines.join("\n") };
}
