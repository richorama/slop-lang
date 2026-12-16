import type { ByteSpan } from "./diagnostics.js";
import type { Token } from "./lexer.js";

export interface ModuleCst {
  kind: "Module";
  file: string;
  tokens: Token[];
  trailingTrivia: string;
  moduleDecl: ModuleDeclCst;
  exports: ExportDeclCst[];
  declarations: DeclCst[];
  span: ByteSpan;
}

export interface ModuleDeclCst {
  kind: "ModuleDecl";
  keywordToken: Token;
  nameToken: Token;
  name: string;
  span: ByteSpan;
}

export interface ExportDeclCst {
  kind: "ExportDecl";
  keywordToken: Token;
  nameTokens: Token[];
  names: string[];
  span: ByteSpan;
}

export type DeclCst = DefnDeclCst;

export interface TypeCst {
  kind: "TypeRef";
  nameToken: Token;
  name: string;
  args: TypeCst[];
  span: ByteSpan;
}

export interface ParamCst {
  kind: "Param";
  nameToken: Token;
  name: string;
  type: TypeCst;
  span: ByteSpan;
}

export interface IdClauseCst {
  kind: "IdClause";
  keywordToken: Token;
  valueToken: Token;
  value: string;
  span: ByteSpan;
}

export interface ContractClauseCst {
  kind: "RequiresClause" | "EnsuresClause";
  keywordToken: Token;
  predicate: ExprCst;
  span: ByteSpan;
}

export interface BodyClauseCst {
  kind: "BodyClause";
  keywordToken: Token;
  expr: ExprCst;
  span: ByteSpan;
}

export interface DefnDeclCst {
  kind: "DefnDecl";
  keywordToken: Token;
  nameToken: Token;
  name: string;
  params: ParamCst[];
  returnType: TypeCst;
  effect: { kind: "pure"; token: Token };
  idClause?: IdClauseCst;
  requires: ContractClauseCst[];
  ensures: ContractClauseCst[];
  body: BodyClauseCst;
  span: ByteSpan;
}

export type ExprCst =
  | IntLitExprCst
  | BoolLitExprCst
  | StringLitExprCst
  | RefExprCst
  | CallExprCst
  | LetExprCst
  | IfExprCst;

export interface IntLitExprCst {
  kind: "IntLitExpr";
  token: Token;
  value: bigint;
  span: ByteSpan;
}

export interface BoolLitExprCst {
  kind: "BoolLitExpr";
  token: Token;
  value: boolean;
  span: ByteSpan;
}

export interface StringLitExprCst {
  kind: "StringLitExpr";
  token: Token;
  value: string;
  scalarCount: number;
  span: ByteSpan;
}

export interface RefExprCst {
  kind: "RefExpr";
  token: Token;
  name: string;
  span: ByteSpan;
}

export interface CallExprCst {
  kind: "CallExpr";
  parenthesized: boolean;
  callee: ExprCst;
  args: ExprCst[];
  span: ByteSpan;
}

export interface LetExprCst {
  kind: "LetExpr";
  keywordToken: Token;
  nameToken: Token;
  name: string;
  typeAnnotation?: TypeCst;
  blockInit: boolean;
  init: ExprCst;
  body: ExprCst;
  span: ByteSpan;
}

export interface IfExprCst {
  kind: "IfExpr";
  keywordToken: Token;
  condition: ExprCst;
  thenBranch: ExprCst;
  elseBranch: ExprCst;
  span: ByteSpan;
}
