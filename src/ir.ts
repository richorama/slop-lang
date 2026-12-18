import type { ByteSpan } from "./diagnostics.js";

export type SlopType =
  | { kind: "Int" }
  | { kind: "Bool" }
  | { kind: "String" }
  | { kind: "Unit" }
  | { kind: "ForeignError" }
  | { kind: "Vec"; element: SlopType }
  | { kind: "Option"; element: SlopType }
  | { kind: "Result"; ok: SlopType; err: SlopType }
  | { kind: "Fn"; params: SlopType[]; returnType: SlopType }
  | { kind: "Record"; moduleName: string; name: string }
  | { kind: "Enum"; moduleName: string; name: string };

export type FnType = Extract<SlopType, { kind: "Fn" }>;

export const T_INT: SlopType = { kind: "Int" };
export const T_BOOL: SlopType = { kind: "Bool" };
export const T_STRING: SlopType = { kind: "String" };
export const T_UNIT: SlopType = { kind: "Unit" };
export const T_FOREIGN_ERROR: SlopType = { kind: "ForeignError" };

export function typeKey(moduleName: string, name: string): string {
  return `${moduleName}::${name}`;
}

export function typesEqual(a: SlopType, b: SlopType): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "Int":
    case "Bool":
    case "String":
    case "Unit":
    case "ForeignError":
      return true;
    case "Vec":
      return typesEqual(a.element, (b as Extract<SlopType, { kind: "Vec" }>).element);
    case "Option":
      return typesEqual(a.element, (b as Extract<SlopType, { kind: "Option" }>).element);
    case "Result": {
      const br = b as Extract<SlopType, { kind: "Result" }>;
      return typesEqual(a.ok, br.ok) && typesEqual(a.err, br.err);
    }
    case "Fn": {
      const bf = b as FnType;
      if (a.params.length !== bf.params.length) return false;
      for (let i = 0; i < a.params.length; i++) {
        if (!typesEqual(a.params[i]!, bf.params[i]!)) return false;
      }
      return typesEqual(a.returnType, bf.returnType);
    }
    case "Record": {
      const br = b as Extract<SlopType, { kind: "Record" }>;
      return a.moduleName === br.moduleName && a.name === br.name;
    }
    case "Enum": {
      const be = b as Extract<SlopType, { kind: "Enum" }>;
      return a.moduleName === be.moduleName && a.name === be.name;
    }
  }
}

export function formatType(t: SlopType): string {
  switch (t.kind) {
    case "Int":
    case "Bool":
    case "String":
    case "Unit":
    case "ForeignError":
      return t.kind;
    case "Vec":
      return `Vec<${formatType(t.element)}>`;
    case "Option":
      return `Option<${formatType(t.element)}>`;
    case "Result":
      return `Result<${formatType(t.ok)}, ${formatType(t.err)}>`;
    case "Fn":
      return `Fn<[${t.params.map(formatType).join(", ")}], ${formatType(t.returnType)}>`;
    case "Record":
    case "Enum":
      return t.name;
  }
}

export const PRIMITIVES = [
  "+", "-", "*", "div", "rem", "<", "<=", ">", ">=", "=", "!=", "not", "and", "or",
  "int-abs", "int-min", "int-max", "int-sqrt", "int-to-string",
  "string-length", "string-utf8-length", "string-append", "string-join", "string-split", "string-segments",
  "length", "at", "vec-push", "vec-concat", "vec-flatten", "vec-slice", "map", "filter", "filter-map", "fold", "vec-scan",
] as const;
export type PrimitiveOp = typeof PRIMITIVES[number];

export interface ImportSymbolIr {
  kind: "Record" | "Enum" | "Function";
  moduleName: string;
  name: string;
}

export interface ModuleIr {
  file: string;
  moduleName: string;
  imports: ImportSymbolIr[];
  exports: string[];
  records: RecordIr[];
  enums: EnumIr[];
  functions: FunctionIr[];
  examples: ExampleIr[];
  typeRegistry: Record<string, RecordIr | EnumIr>;
}

export interface RecordFieldIr {
  name: string;
  type: SlopType;
  span: ByteSpan;
}

export interface RecordIr {
  kind: "RecordDecl";
  moduleName: string;
  name: string;
  exported: boolean;
  ownerId?: string;
  fields: RecordFieldIr[];
  span: ByteSpan;
}

export interface EnumCaseIr {
  name: string;
  payloadType?: SlopType;
  span: ByteSpan;
}

export interface EnumIr {
  kind: "EnumDecl";
  moduleName: string;
  name: string;
  exported: boolean;
  ownerId?: string;
  cases: EnumCaseIr[];
  span: ByteSpan;
}

export interface ParamIr {
  varId: number;
  name: string;
  type: SlopType;
  span: ByteSpan;
}

export interface FunctionIr {
  fnId: number;
  moduleName: string;
  name: string;
  exported: boolean;
  ownerId?: string;
  params: ParamIr[];
  returnType: SlopType;
  requires: ExprIr[];
  ensures: ExprIr[];
  /** Direct calls and named function values, including those inside closures. */
  references: string[];
  /** Source-level decision, sharing its checked expressions with the lowered Cond. */
  decision?: {
    rejects: { error: string; predicate: ExprIr }[];
    accept: ExprIr;
  };
  body: ExprIr;
  span: ByteSpan;
}

export interface ExampleIr {
  references: string[];
  label: string;
  expr: ExprIr;
  span: ByteSpan;
}

export type CtorKind = "None" | "Some" | "Ok" | "Err" | "ForeignError" | "EnumCase";

export type PatternIr =
  | { kind: "BoolPat"; value: boolean; span: ByteSpan }
  | { kind: "WildcardPat"; span: ByteSpan }
  | { kind: "BindPat"; varId: number; name: string; type: SlopType; span: ByteSpan }
  | {
      kind: "CtorPat";
      ctorKind: CtorKind;
      displayName: string;
      caseName: string;
      payload?: PatternIr;
      span: ByteSpan;
    };

export interface MatchArmIr {
  pattern: PatternIr;
  body: ExprIr;
  span: ByteSpan;
}

export type ExprIr =
  | IntLitIr
  | BoolLitIr
  | StringLitIr
  | UnitLitIr
  | VarRefIr
  | FnRefIr
  | ResultRefIr
  | VectorIr
  | ConstructIr
  | RecordInitIr
  | FieldIr
  | WithIr
  | PrimCallIr
  | UserCallIr
  | IndirectCallIr
  | LetIr
  | IfIr
  | CondIr
  | MatchIr
  | FnIr;

export interface IntLitIr {
  kind: "IntLit";
  value: bigint;
  type: SlopType;
  span: ByteSpan;
}

export interface BoolLitIr {
  kind: "BoolLit";
  value: boolean;
  type: SlopType;
  span: ByteSpan;
}

export interface StringLitIr {
  kind: "StringLit";
  value: string;
  scalarCount: number;
  type: SlopType;
  span: ByteSpan;
}

export interface UnitLitIr {
  kind: "UnitLit";
  type: SlopType;
  span: ByteSpan;
}

export interface VarRefIr {
  kind: "VarRef";
  varId: number;
  name: string;
  type: SlopType;
  span: ByteSpan;
}

export interface FnRefIr {
  kind: "FnRef";
  moduleName: string;
  fnId: number;
  name: string;
  type: FnType;
  span: ByteSpan;
}

export interface ResultRefIr {
  kind: "ResultRef";
  type: SlopType;
  span: ByteSpan;
}

export interface VectorIr {
  kind: "Vector";
  elements: ExprIr[];
  type: SlopType;
  span: ByteSpan;
}

export interface ConstructIr {
  kind: "Construct";
  ctorKind: CtorKind;
  displayName: string;
  enumModule?: string;
  enumName?: string;
  caseName: string;
  payload?: ExprIr;
  type: SlopType;
  span: ByteSpan;
}

export interface FieldInitIr {
  name: string;
  value: ExprIr;
  span: ByteSpan;
}

export interface RecordInitIr {
  kind: "RecordInit";
  recordModule: string;
  recordName: string;
  fields: FieldInitIr[];
  type: SlopType;
  span: ByteSpan;
}

export interface FieldIr {
  kind: "Field";
  target: ExprIr;
  fieldName: string;
  type: SlopType;
  span: ByteSpan;
}

export interface WithIr {
  kind: "With";
  target: ExprIr;
  updates: FieldInitIr[];
  type: SlopType;
  span: ByteSpan;
}

export interface PrimCallIr {
  kind: "PrimCall";
  op: PrimitiveOp;
  args: ExprIr[];
  type: SlopType;
  span: ByteSpan;
}

export interface UserCallIr {
  kind: "UserCall";
  moduleName: string;
  fnId: number;
  name: string;
  args: ExprIr[];
  type: SlopType;
  span: ByteSpan;
}

export interface IndirectCallIr {
  kind: "IndirectCall";
  callee: ExprIr;
  args: ExprIr[];
  type: SlopType;
  span: ByteSpan;
}

export interface LetIr {
  kind: "Let";
  varId: number;
  name: string;
  annotatedType?: SlopType;
  init: ExprIr;
  body: ExprIr;
  type: SlopType;
  span: ByteSpan;
}

export interface IfIr {
  kind: "If";
  condition: ExprIr;
  thenBranch: ExprIr;
  elseBranch: ExprIr;
  type: SlopType;
  span: ByteSpan;
}

export interface CondCaseIr {
  predicate: ExprIr;
  value: ExprIr;
  span: ByteSpan;
}

export interface CondIr {
  kind: "Cond";
  cases: CondCaseIr[];
  elseBranch: ExprIr;
  type: SlopType;
  span: ByteSpan;
}

export interface MatchIr {
  kind: "Match";
  subject: ExprIr;
  arms: MatchArmIr[];
  type: SlopType;
  span: ByteSpan;
}

export interface FnIr {
  kind: "Fn";
  params: ParamIr[];
  returnType: SlopType;
  body: ExprIr;
  type: FnType;
  span: ByteSpan;
}
