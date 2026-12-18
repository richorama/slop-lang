import type { ByteSpan } from "./diagnostics.js";
import type { Token } from "./lexer.js";

export interface ModuleCst {
  kind: "Module";
  file: string;
  tokens: Token[];
  trailingTrivia: string;
  moduleDecl: ModuleDeclCst;
  uses: UseDeclCst[];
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

export interface UseDeclCst {
  kind: "UseDecl";
  keywordToken: Token;
  moduleToken: Token;
  moduleName: string;
  nameTokens: Token[];
  names: string[];
  span: ByteSpan;
}

export interface ExportDeclCst {
  kind: "ExportDecl";
  keywordToken: Token;
  nameTokens: Token[];
  names: string[];
  span: ByteSpan;
}

export type DeclCst = DefnDeclCst | RecordDeclCst | EnumDeclCst | ExampleDeclCst;

export type TypeCst = NamedTypeCst | FnTypeCst;

export interface NamedTypeCst {
  kind: "TypeRef";
  nameToken: Token;
  name: string;
  args: TypeCst[];
  span: ByteSpan;
}

export interface FnTypeCst {
  kind: "FnType";
  nameToken: Token;
  params: TypeCst[];
  returnType: TypeCst;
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

export interface RejectClauseCst {
  caseToken: Token;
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
  rejects: RejectClauseCst[];
  body: BodyClauseCst;
  span: ByteSpan;
}

export interface RecordFieldDeclCst {
  kind: "RecordFieldDecl";
  nameToken: Token;
  name: string;
  type: TypeCst;
  span: ByteSpan;
}

export interface RecordDeclCst {
  kind: "RecordDecl";
  keywordToken: Token;
  nameToken: Token;
  name: string;
  idClause?: IdClauseCst;
  fields: RecordFieldDeclCst[];
  span: ByteSpan;
}

export interface EnumCaseDeclCst {
  kind: "EnumCaseDecl";
  nameToken: Token;
  name: string;
  payloadType?: TypeCst;
  span: ByteSpan;
}

export interface EnumDeclCst {
  kind: "EnumDecl";
  keywordToken: Token;
  nameToken: Token;
  name: string;
  idClause?: IdClauseCst;
  cases: EnumCaseDeclCst[];
  span: ByteSpan;
}

export interface ExampleDeclCst {
  kind: "ExampleDecl";
  keywordToken: Token;
  labelToken: Token;
  label: string;
  expr: ExprCst;
  span: ByteSpan;
}

export interface FieldInitCst {
  kind: "FieldInit";
  keywordToken: Token;
  name: string;
  value: ExprCst;
  span: ByteSpan;
}

export interface CondCaseCst {
  kind: "CondCase";
  keywordToken: Token;
  predicate: ExprCst;
  value: ExprCst;
  span: ByteSpan;
}

export type PatternCst = BoolPatCst | WildcardPatCst | BindPatCst | CtorPatCst;

export interface BoolPatCst {
  kind: "BoolPat";
  token: Token;
  value: boolean;
  span: ByteSpan;
}

export interface WildcardPatCst {
  kind: "WildcardPat";
  token: Token;
  span: ByteSpan;
}

export interface BindPatCst {
  kind: "BindPat";
  token: Token;
  name: string;
  span: ByteSpan;
}

export interface CtorPatCst {
  kind: "CtorPat";
  nameToken: Token;
  name: string;
  payload?: PatternCst;
  span: ByteSpan;
}

export interface MatchArmCst {
  kind: "MatchArm";
  keywordToken: Token;
  pattern: PatternCst;
  body: ExprCst;
  span: ByteSpan;
}

export type ExprCst =
  | IntLitExprCst
  | BoolLitExprCst
  | StringLitExprCst
  | UnitLitExprCst
  | VectorExprCst
  | RefExprCst
  | CallExprCst
  | RecordInitExprCst
  | FieldExprCst
  | WithExprCst
  | LetExprCst
  | IfExprCst
  | CondExprCst
  | MatchExprCst
  | FnExprCst;

export interface UnitLitExprCst {
  kind: "UnitLitExpr";
  token: Token;
  span: ByteSpan;
}

export interface VectorExprCst {
  kind: "VectorExpr";
  elements: ExprCst[];
  span: ByteSpan;
}

export interface RecordInitExprCst {
  kind: "RecordInitExpr";
  nameToken: Token;
  recordName: string;
  fields: FieldInitCst[];
  span: ByteSpan;
}

export interface FieldExprCst {
  kind: "FieldExpr";
  keywordToken: Token;
  target: ExprCst;
  fieldToken: Token;
  fieldName: string;
  span: ByteSpan;
}

export interface WithExprCst {
  kind: "WithExpr";
  keywordToken: Token;
  target: ExprCst;
  updates: FieldInitCst[];
  span: ByteSpan;
}

export interface CondExprCst {
  kind: "CondExpr";
  keywordToken: Token;
  cases: CondCaseCst[];
  elseBranch: ExprCst;
  span: ByteSpan;
}

export interface MatchExprCst {
  kind: "MatchExpr";
  keywordToken: Token;
  subject: ExprCst;
  arms: MatchArmCst[];
  span: ByteSpan;
}

export interface FnExprCst {
  kind: "FnExpr";
  keywordToken: Token;
  params: ParamCst[];
  returnType: TypeCst;
  effect: { kind: "pure"; token: Token };
  body: ExprCst;
  span: ByteSpan;
}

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

// An external change request is never a declaration in the application.
export interface ChangeCst {
  target: Token;
  definitions: { name: Token; value: ExprCst }[];
  preservePolicy: boolean;
  scaling?: { by?: string };
  limits?: { fuel?: number; vectorCopies?: number };
  clauses: { keyword: Token; guard?: ExprCst; predicate?: ExprCst }[];
}
