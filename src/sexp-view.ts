import type { ExprIr, FunctionIr, ModuleIr } from "./ir.js";

/** RFC 8785 / JSON string serialization preserving exact Unicode scalars. */
function canonicalJsonString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0x22) out += '\\"';
    else if (ch === 0x5c) out += "\\\\";
    else if (ch === 0x08) out += "\\b";
    else if (ch === 0x0c) out += "\\f";
    else if (ch === 0x0a) out += "\\n";
    else if (ch === 0x0d) out += "\\r";
    else if (ch === 0x09) out += "\\t";
    else if (ch < 0x20) out += `\\u${ch.toString(16).padStart(4, "0")}`;
    else out += s[i]!;
  }
  out += '"';
  return out;
}

/** Canonical schema-v1 `sexp-view` serialization of a resolved surface expression. */
export function serializeExprView(expr: ExprIr): string {
  switch (expr.kind) {
    case "IntLit":
      return `(int ${expr.value === 0n ? "0" : expr.value.toString(10)})`;
    case "BoolLit":
      return `(bool ${expr.value ? "true" : "false"})`;
    case "StringLit":
      return `(string ${canonicalJsonString(expr.value)})`;
    case "VarRef":
      return `(ref ${expr.name})`;
    case "ResultRef":
      return `(ref result)`;
    case "PrimCall": {
      const renderedArgs = expr.args.map(serializeExprView).join(" ");
      return renderedArgs.length > 0
        ? `(call (primitive ${expr.op}) ${renderedArgs})`
        : `(call (primitive ${expr.op}))`;
    }
    case "UserCall": {
      const renderedArgs = expr.args.map(serializeExprView).join(" ");
      return renderedArgs.length > 0
        ? `(call (ref ${expr.name}) ${renderedArgs})`
        : `(call (ref ${expr.name}))`;
    }
    case "Let": {
      const ann = expr.annotatedType ? `(type ${expr.annotatedType})` : "(no-type)";
      return `(let ${expr.name} ${ann} ${serializeExprView(expr.init)} ${serializeExprView(expr.body)})`;
    }
    case "If":
      return `(if ${serializeExprView(expr.condition)} ${serializeExprView(expr.thenBranch)} ${serializeExprView(expr.elseBranch)})`;
  }
}

export function serializeFunctionView(fn: FunctionIr): string {
  const params = fn.params.map((p) => `(${p.name} (type ${p.type}))`).join(" ");
  const parts: string[] = [
    `defn ${fn.name}`,
    `(params${params.length > 0 ? " " + params : ""})`,
    `(returns (type ${fn.returnType}))`,
    `(effect pure)`,
  ];
  if (fn.ownerId) {
    parts.push(`(id ${canonicalJsonString(fn.ownerId)})`);
  }
  for (const r of fn.requires) {
    parts.push(`(requires ${serializeExprView(r)})`);
  }
  for (const e of fn.ensures) {
    parts.push(`(ensures ${serializeExprView(e)})`);
  }
  parts.push(`(body ${serializeExprView(fn.body)})`);
  return `(${parts.join(" ")})`;
}

export function serializeModuleView(ir: ModuleIr): string {
  const parts: string[] = [`module ${ir.moduleName}`];
  if (ir.exports.length > 0) {
    parts.push(`(export ${ir.exports.join(" ")})`);
  }
  for (const fn of ir.functions) {
    parts.push(serializeFunctionView(fn));
  }
  return `(${parts.join("\n  ")})`;
}

