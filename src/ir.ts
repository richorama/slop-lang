import type { ByteSpan } from "./diagnostics.js";

export type ScalarType = "Int" | "Bool" | "String";

export type PrimitiveOp =
  | "+"
  | "-"
  | "*"
  | "<"
  | "<="
  | ">"
  | ">="
  | "="
  | "!="
  | "not"
  | "and"
  | "or"
  | "string-length"
  | "string-append";

export interface ModuleIr {
  file: string;
  moduleName: string;
  exports: string[];
  functions: FunctionIr[];
}

export interface ParamIr {
  varId: number;
  name: string;
  type: ScalarType;
  span: ByteSpan;
}

export interface FunctionIr {
  fnId: number;
  name: string;
  exported: boolean;
  ownerId?: string;
  params: ParamIr[];
  returnType: ScalarType;
  requires: ExprIr[];
  ensures: ExprIr[];
  body: ExprIr;
  span: ByteSpan;
}

export type ExprIr =
  | IntLitIr
  | BoolLitIr
  | StringLitIr
  | VarRefIr
  | ResultRefIr
  | PrimCallIr
  | UserCallIr
  | LetIr
  | IfIr;

export interface IntLitIr {
  kind: "IntLit";
  value: bigint;
  type: "Int";
  span: ByteSpan;
}

export interface BoolLitIr {
  kind: "BoolLit";
  value: boolean;
  type: "Bool";
  span: ByteSpan;
}

export interface StringLitIr {
  kind: "StringLit";
  value: string;
  scalarCount: number;
  type: "String";
  span: ByteSpan;
}

export interface VarRefIr {
  kind: "VarRef";
  varId: number;
  name: string;
  type: ScalarType;
  span: ByteSpan;
}

export interface ResultRefIr {
  kind: "ResultRef";
  type: ScalarType;
  span: ByteSpan;
}

export interface PrimCallIr {
  kind: "PrimCall";
  op: PrimitiveOp;
  args: ExprIr[];
  type: ScalarType;
  span: ByteSpan;
}

export interface UserCallIr {
  kind: "UserCall";
  fnId: number;
  name: string;
  args: ExprIr[];
  type: ScalarType;
  span: ByteSpan;
}

export interface LetIr {
  kind: "Let";
  varId: number;
  name: string;
  annotatedType?: ScalarType;
  init: ExprIr;
  body: ExprIr;
  type: ScalarType;
  span: ByteSpan;
}

export interface IfIr {
  kind: "If";
  condition: ExprIr;
  thenBranch: ExprIr;
  elseBranch: ExprIr;
  type: ScalarType;
  span: ByteSpan;
}
