import type { EnumIr, ExampleIr, ExprIr, FunctionIr, SlopType, ModuleIr, PatternIr, RecordIr } from "./ir.js";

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

export function serializeTypeView(t: SlopType): string {
  switch (t.kind) {
    case "Int":
    case "Bool":
    case "String":
    case "Unit":
    case "ForeignError":
      return t.kind;
    case "Vec":
      return `(Vec ${serializeTypeView(t.element)})`;
    case "Option":
      return `(Option ${serializeTypeView(t.element)})`;
    case "Result":
      return `(Result ${serializeTypeView(t.ok)} ${serializeTypeView(t.err)})`;
    case "Fn": {
      const ps = t.params.map(serializeTypeView).join(" ");
      const typesNode = ps.length > 0 ? `(types ${ps})` : "(types)";
      return `(Fn ${typesNode} ${serializeTypeView(t.returnType)})`;
    }
    case "Record":
    case "Enum":
      return t.name;
  }
}

export function serializePatternView(p: PatternIr): string {
  switch (p.kind) {
    case "WildcardPat":
      return "(p-wildcard)";
    case "BoolPat":
      return `(p-bool ${p.value ? "true" : "false"})`;
    case "BindPat":
      return `(p-bind ${p.name})`;
    case "CtorPat":
      return p.payload
        ? `(p-construct ${p.displayName} ${serializePatternView(p.payload)})`
        : `(p-construct ${p.displayName})`;
  }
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
    case "UnitLit":
      return "(unit)";
    case "VarRef":
      return `(ref ${expr.name})`;
    case "FnRef":
      return `(ref ${expr.name})`;
    case "ResultRef":
      return `(ref result)`;
    case "Vector": {
      const elems = expr.elements.map(serializeExprView).join(" ");
      return elems.length > 0 ? `(vector ${elems})` : "(vector)";
    }
    case "Construct":
      return expr.payload
        ? `(construct ${expr.displayName} ${serializeExprView(expr.payload)})`
        : `(construct ${expr.displayName})`;
    case "RecordInit": {
      const fields = expr.fields.map((f) => `(:${f.name} ${serializeExprView(f.value)})`).join(" ");
      return `(record ${expr.recordName} ${fields})`;
    }
    case "Field":
      return `(field ${serializeExprView(expr.target)} :${expr.fieldName})`;
    case "With": {
      const updates = expr.updates.map((u) => `(:${u.name} ${serializeExprView(u.value)})`).join(" ");
      return `(with ${serializeExprView(expr.target)} ${updates})`;
    }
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
    case "IndirectCall": {
      const renderedArgs = expr.args.map(serializeExprView).join(" ");
      return renderedArgs.length > 0
        ? `(call ${serializeExprView(expr.callee)} ${renderedArgs})`
        : `(call ${serializeExprView(expr.callee)})`;
    }
    case "Let": {
      const ann = expr.annotatedType ? `(type ${serializeTypeView(expr.annotatedType)})` : "(no-type)";
      return `(let ${expr.name} ${ann} ${serializeExprView(expr.init)} ${serializeExprView(expr.body)})`;
    }
    case "If":
      return `(if ${serializeExprView(expr.condition)} ${serializeExprView(expr.thenBranch)} ${serializeExprView(expr.elseBranch)})`;
    case "Cond": {
      const cases = expr.cases
        .map((c) => `(case ${serializeExprView(c.predicate)} ${serializeExprView(c.value)})`)
        .join(" ");
      return `(cond ${cases} (else ${serializeExprView(expr.elseBranch)}))`;
    }
    case "Match": {
      const arms = expr.arms
        .map((a) => `(arm ${serializePatternView(a.pattern)} ${serializeExprView(a.body)})`)
        .join(" ");
      return `(match ${serializeExprView(expr.subject)} ${arms})`;
    }
    case "Fn": {
      const params = expr.params.map((p) => `(param ${p.name} ${serializeTypeView(p.type)})`).join(" ");
      return `(fn (${params}) ${serializeTypeView(expr.returnType)} (effects) ${serializeExprView(expr.body)})`;
    }
  }
}

export function serializeRecordView(rec: RecordIr): string {
  const parts: string[] = [`record-decl ${rec.name}`];
  if (rec.ownerId) parts.push(`(id ${canonicalJsonString(rec.ownerId)})`);
  for (const f of rec.fields) {
    parts.push(`(field-decl ${f.name} (type ${serializeTypeView(f.type)}))`);
  }
  return `(${parts.join(" ")})`;
}

export function serializeEnumView(en: EnumIr): string {
  const parts: string[] = [`enum-decl ${en.name}`];
  if (en.ownerId) parts.push(`(id ${canonicalJsonString(en.ownerId)})`);
  for (const c of en.cases) {
    parts.push(c.payloadType ? `(case-decl ${c.name} (type ${serializeTypeView(c.payloadType)}))` : `(case-decl ${c.name})`);
  }
  return `(${parts.join(" ")})`;
}

export function serializeFunctionView(fn: FunctionIr): string {
  const params = fn.params.map((p) => `(${p.name} (type ${serializeTypeView(p.type)}))`).join(" ");
  const parts: string[] = [
    `defn ${fn.name}`,
    `(params${params.length > 0 ? " " + params : ""})`,
    `(returns (type ${serializeTypeView(fn.returnType)}))`,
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
  if (fn.decision) {
    for (const rule of fn.decision.rejects) {
      parts.push(`(reject ${rule.error} ${serializeExprView(rule.predicate)})`);
    }
    parts.push(`(accept ${serializeExprView(fn.decision.accept)})`);
  } else {
    parts.push(`(body ${serializeExprView(fn.body)})`);
  }
  return `(${parts.join(" ")})`;
}

export function serializeExampleView(ex: ExampleIr): string {
  return `(example ${canonicalJsonString(ex.label)} ${serializeExprView(ex.expr)})`;
}

export function serializeModuleView(ir: ModuleIr): string {
  const parts: string[] = [`module ${ir.moduleName}`];
  if (ir.exports.length > 0) {
    parts.push(`(export ${ir.exports.join(" ")})`);
  }
  for (const rec of ir.records) {
    parts.push(serializeRecordView(rec));
  }
  for (const en of ir.enums) {
    parts.push(serializeEnumView(en));
  }
  for (const fn of ir.functions) {
    parts.push(serializeFunctionView(fn));
  }
  for (const ex of ir.examples) {
    parts.push(serializeExampleView(ex));
  }
  return `(${parts.join("\n  ")})`;
}
