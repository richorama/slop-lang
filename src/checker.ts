import type { DefnDeclCst, ExprCst, ModuleCst, TypeCst } from "./cst.js";
import { makeDiagnostic, type ByteSpan, type Diagnostic } from "./diagnostics.js";
import type { ExprIr, FunctionIr, ModuleIr, ParamIr, PrimitiveOp, ScalarType } from "./ir.js";
import { DEFAULT_PROFILE, type BuildProfile } from "./profile.js";

export interface CheckResult {
  ir: ModuleIr | null;
  diagnostics: Diagnostic[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const STAGE1_PRIMITIVES = new Set<string>([
  "+",
  "-",
  "*",
  "<",
  "<=",
  ">",
  ">=",
  "=",
  "!=",
  "not",
  "and",
  "or",
  "string-length",
  "string-append",
]);

const STAGE2_PRIMITIVES_AND_CTORS = new Set<string>([
  "div",
  "rem",
  "length",
  "at",
  "vec-push",
  "vec-concat",
  "map",
  "fold",
  "Some",
  "None",
  "Ok",
  "Err",
  "ForeignError.Rejected",
  "ForeignError.InvalidOutput",
]);

const STAGE2_TYPES = new Set<string>([
  "Unit",
  "Vec",
  "Option",
  "Result",
  "Fn",
  "Cap",
  "ForeignError",
]);

const RESERVED_BINDERS = new Set<string>([
  // Declaration / clause words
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
  // Expression special forms & contextual markers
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
  // Built-in types
  "Int",
  "Bool",
  "String",
  ...STAGE2_TYPES,
  ...STAGE1_PRIMITIVES,
  ...STAGE2_PRIMITIVES_AND_CTORS,
]);

interface FnSig {
  fnId: number;
  name: string;
  ownerId?: string;
  params: Array<{ name: string; type: ScalarType; span: ByteSpan }>;
  returnType: ScalarType;
  span: ByteSpan;
}

interface LocalBinding {
  varId: number;
  name: string;
  type: ScalarType;
  span: ByteSpan;
  used: boolean;
  isParam: boolean;
}

export function checkModule(cst: ModuleCst, profile: BuildProfile = DEFAULT_PROFILE): CheckResult {
  const diagnostics: Diagnostic[] = [];
  const fnSigs = new Map<string, FnSig>();
  const seenIds = new Map<string, { name: string; span: ByteSpan }>();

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

  const resolveType = (t: TypeCst, ownerId?: string): ScalarType | null => {
    if (STAGE2_TYPES.has(t.name)) {
      err("E_UNSUPPORTED", `Type '${t.name}' is not supported in Stage 1`, t.span, ownerId);
      return null;
    }
    if (t.name === "Int" || t.name === "Bool" || t.name === "String") {
      if (t.args.length > 0) {
        err("E_TYPE", `Scalar type '${t.name}' does not take type arguments`, t.span, ownerId);
        return null;
      }
      return t.name;
    }
    err("E_NAME", `Unknown type '${t.name}'`, t.span, ownerId);
    return null;
  };

  // Pass 1: Collect exports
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

  // Pass 1: Resolve all function signatures & IDs
  let nextFnId = 0;
  for (const decl of cst.declarations) {
    const ownerId = decl.idClause?.value;
    if (RESERVED_BINDERS.has(decl.name)) {
      err("E_SCOPE", `Reserved name '${decl.name}' cannot be bound as a declaration`, decl.nameToken.span, ownerId);
    }

    const existingFn = fnSigs.get(decl.name);
    if (existingFn) {
      err("E_NAME", `Duplicate declaration '${decl.name}'`, decl.nameToken.span, ownerId, [
        { message: "First declared here", span: existingFn.span },
      ]);
      continue;
    }

    if (decl.idClause) {
      if (!UUID_RE.test(decl.idClause.value)) {
        err(
          "E_SYNTAX",
          `Invalid declaration id '${decl.idClause.value}'; expected canonical lower-case 8-4-4-4-12 UUID`,
          decl.idClause.valueToken.span,
        );
      } else {
        const prevId = seenIds.get(decl.idClause.value);
        if (prevId) {
          err(
            "E_DUPLICATE_ID",
            `Duplicate declaration id '${decl.idClause.value}'`,
            decl.idClause.valueToken.span,
            decl.idClause.value,
            [{ message: `First used by '${prevId.name}' here`, span: prevId.span }],
          );
        } else {
          seenIds.set(decl.idClause.value, { name: decl.name, span: decl.idClause.valueToken.span });
        }
      }
    }

    const params: Array<{ name: string; type: ScalarType; span: ByteSpan }> = [];
    for (const p of decl.params) {
      const pType = resolveType(p.type, ownerId);
      if (pType) {
        params.push({ name: p.name, type: pType, span: p.span });
      }
    }
    const retType = resolveType(decl.returnType, ownerId);
    if (retType && params.length === decl.params.length) {
      fnSigs.set(decl.name, {
        fnId: nextFnId++,
        name: decl.name,
        ownerId,
        params,
        returnType: retType,
        span: decl.nameToken.span,
      });
    }
  }

  // Verify exports refer to local declarations and exported declarations have UUIDs
  for (const [expName, expSpan] of exportedNames) {
    const sig = fnSigs.get(expName);
    if (!sig) {
      err("E_NAME", `Exported name '${expName}' is not declared in module '${cst.moduleDecl.name}'`, expSpan);
    } else if (!sig.ownerId) {
      err("E_SYNTAX", `Exported declaration '${expName}' must have an 'id "UUID"' clause`, sig.span);
    }
  }

  // Pass 2: Check all function bodies & contracts (including private/uncalled functions)
  let nextVarId = 0;
  const irFunctions: FunctionIr[] = [];

  for (const decl of cst.declarations) {
    const sig = fnSigs.get(decl.name);
    if (!sig) continue;
    const ownerId = sig.ownerId;

    const env = new Map<string, LocalBinding>();
    const irParams: ParamIr[] = [];

    for (let i = 0; i < decl.params.length; i++) {
      const pCst = decl.params[i]!;
      const pSig = sig.params[i]!;
      if (RESERVED_BINDERS.has(pSig.name)) {
        err("E_SCOPE", `Reserved name '${pSig.name}' cannot be bound as a parameter`, pCst.nameToken.span, ownerId);
        continue;
      }
      const existingDecl = fnSigs.get(pSig.name);
      if (existingDecl) {
        err("E_SCOPE", `Parameter '${pSig.name}' shadows module declaration '${pSig.name}'`, pCst.nameToken.span, ownerId, [
          { message: "Module declaration here", span: existingDecl.span },
        ]);
        continue;
      }
      const existingParam = env.get(pSig.name);
      if (existingParam) {
        err("E_SCOPE", `Duplicate parameter name '${pSig.name}'`, pCst.nameToken.span, ownerId, [
          { message: "First declared here", span: existingParam.span },
        ]);
        continue;
      }
      const varId = nextVarId++;
      const binding: LocalBinding = {
        varId,
        name: pSig.name,
        type: pSig.type,
        span: pCst.nameToken.span,
        used: false,
        isParam: true,
      };
      env.set(pSig.name, binding);
      irParams.push({ varId, name: pSig.name, type: pSig.type, span: pSig.span });
    }

    const checkExpr = (
      expr: ExprCst,
      scope: Map<string, LocalBinding>,
      opts: { inContract: boolean; allowResult: boolean },
    ): ExprIr | null => {
      switch (expr.kind) {
        case "IntLitExpr":
          return { kind: "IntLit", value: expr.value, type: "Int", span: expr.span };
        case "BoolLitExpr":
          return { kind: "BoolLit", value: expr.value, type: "Bool", span: expr.span };
        case "StringLitExpr":
          if (expr.scalarCount > profile.maxStringScalars) {
            err(
              "E_LIMIT",
              `String literal exceeds maxStringScalars (${profile.maxStringScalars})`,
              expr.span,
              ownerId,
            );
            return null;
          }
          return {
            kind: "StringLit",
            value: expr.value,
            scalarCount: expr.scalarCount,
            type: "String",
            span: expr.span,
          };
        case "RefExpr": {
          if (expr.name === "result") {
            if (!opts.allowResult) {
              err(
                "E_SCOPE",
                "'result' is only in scope inside 'ensures' postconditions",
                expr.span,
                ownerId,
              );
              return null;
            }
            return { kind: "ResultRef", type: sig.returnType, span: expr.span };
          }
          if (expr.name === "_") {
            err("E_SCOPE", "'_' is a pattern wildcard and cannot be used as a value", expr.span, ownerId);
            return null;
          }
          if (STAGE2_PRIMITIVES_AND_CTORS.has(expr.name)) {
            err("E_UNSUPPORTED", `'${expr.name}' is not supported in Stage 1`, expr.span, ownerId);
            return null;
          }
          if (STAGE1_PRIMITIVES.has(expr.name)) {
            err(
              "E_TYPE",
              `Built-in primitive '${expr.name}' cannot be used as a first-class value`,
              expr.span,
              ownerId,
            );
            return null;
          }
          const local = scope.get(expr.name);
          if (local) {
            local.used = true;
            return { kind: "VarRef", varId: local.varId, name: local.name, type: local.type, span: expr.span };
          }
          if (fnSigs.has(expr.name)) {
            if (opts.inContract) {
              err(
                "E_CONTRACT_FORM",
                `Named function reference '${expr.name}' is not allowed inside contracts`,
                expr.span,
                ownerId,
              );
            } else {
              err(
                "E_UNSUPPORTED",
                `Function-valued reference '${expr.name}' is not supported in Stage 1 (use '(${expr.name})' for a zero-argument call)`,
                expr.span,
                ownerId,
              );
            }
            return null;
          }
          err("E_NAME", `Unbound name '${expr.name}'`, expr.span, ownerId);
          return null;
        }
        case "CallExpr": {
          if (expr.callee.kind !== "RefExpr") {
            err("E_TYPE", "Callee is not a callable function or primitive", expr.callee.span, ownerId);
            return null;
          }
          const calleeName = expr.callee.name;
          if (STAGE2_PRIMITIVES_AND_CTORS.has(calleeName)) {
            err("E_UNSUPPORTED", `Built-in '${calleeName}' is not supported in Stage 1`, expr.callee.span, ownerId);
            return null;
          }

          if (STAGE1_PRIMITIVES.has(calleeName)) {
            const op = calleeName as PrimitiveOp;
            const checkedArgs: ExprIr[] = [];
            for (const a of expr.args) {
              const ca = checkExpr(a, scope, opts);
              if (ca) checkedArgs.push(ca);
            }
            if (checkedArgs.length !== expr.args.length) return null;
            return checkPrimitiveCall(op, checkedArgs, expr.span, ownerId, err);
          }

          // Check if calling a local variable (Stage 1 has no Fn values)
          const local = scope.get(calleeName);
          if (local) {
            err(
              opts.inContract ? "E_CONTRACT_FORM" : "E_TYPE",
              `Cannot call value '${calleeName}' of non-function type '${local.type}'`,
              expr.callee.span,
              ownerId,
            );
            return null;
          }

          const targetSig = fnSigs.get(calleeName);
          if (!targetSig) {
            err("E_NAME", `Unbound function '${calleeName}'`, expr.callee.span, ownerId);
            return null;
          }

          if (opts.inContract) {
            err(
              "E_CONTRACT_FORM",
              `User function '${calleeName}' cannot be called from a contract predicate`,
              expr.callee.span,
              ownerId,
            );
            return null;
          }

          if (expr.args.length !== targetSig.params.length) {
            err(
              "E_ARITY",
              `Function '${calleeName}' expects ${targetSig.params.length} argument(s), got ${expr.args.length}`,
              expr.span,
              ownerId,
            );
            return null;
          }

          const checkedArgs: ExprIr[] = [];
          for (let i = 0; i < expr.args.length; i++) {
            const ca = checkExpr(expr.args[i]!, scope, opts);
            if (!ca) continue;
            const expected = targetSig.params[i]!.type;
            if (ca.type !== expected) {
              err(
                "E_TYPE",
                `Argument ${i + 1} of '${calleeName}' has type '${ca.type}', expected '${expected}'`,
                ca.span,
                ownerId,
              );
              continue;
            }
            checkedArgs.push(ca);
          }
          if (checkedArgs.length !== expr.args.length) return null;
          return {
            kind: "UserCall",
            fnId: targetSig.fnId,
            name: targetSig.name,
            args: checkedArgs,
            type: targetSig.returnType,
            span: expr.span,
          };
        }
        case "LetExpr": {
          // Check initializer BEFORE extending scope (name is not in scope in init)
          const initIr = checkExpr(expr.init, scope, opts);

          let annotatedType: ScalarType | undefined;
          if (expr.typeAnnotation) {
            const resolved = resolveType(expr.typeAnnotation, ownerId);
            if (resolved) annotatedType = resolved;
          }

          if (RESERVED_BINDERS.has(expr.name)) {
            err("E_SCOPE", `Reserved name '${expr.name}' cannot be bound in 'let'`, expr.nameToken.span, ownerId);
            return null;
          }
          const shadowedDecl = fnSigs.get(expr.name);
          if (shadowedDecl) {
            err("E_SCOPE", `Local binding '${expr.name}' shadows module declaration '${expr.name}'`, expr.nameToken.span, ownerId, [
              { message: "Module declaration here", span: shadowedDecl.span },
            ]);
            return null;
          }
          const shadowedLocal = scope.get(expr.name);
          if (shadowedLocal) {
            err("E_SCOPE", `Local binding '${expr.name}' shadows enclosing binding '${expr.name}'`, expr.nameToken.span, ownerId, [
              { message: "Enclosing binding here", span: shadowedLocal.span },
            ]);
            return null;
          }

          if (!initIr) return null;

          if (annotatedType && initIr.type !== annotatedType) {
            err(
              "E_TYPE",
              `Initializer for '${expr.name}' has type '${initIr.type}', expected annotated type '${annotatedType}'`,
              initIr.span,
              ownerId,
            );
            return null;
          }

          const varId = nextVarId++;
          const binding: LocalBinding = {
            varId,
            name: expr.name,
            type: initIr.type,
            span: expr.nameToken.span,
            used: false,
            isParam: false,
          };
          const innerScope = new Map(scope);
          innerScope.set(expr.name, binding);

          const bodyIr = checkExpr(expr.body, innerScope, opts);
          if (!binding.used) {
            err("E_UNUSED_BINDING", `Unused local binding '${expr.name}'`, expr.nameToken.span, ownerId);
          }
          if (!bodyIr) return null;

          return {
            kind: "Let",
            varId,
            name: expr.name,
            annotatedType,
            init: initIr,
            body: bodyIr,
            type: bodyIr.type,
            span: expr.span,
          };
        }
        case "IfExpr": {
          const condIr = checkExpr(expr.condition, scope, opts);
          const thenIr = checkExpr(expr.thenBranch, scope, opts);
          const elseIr = checkExpr(expr.elseBranch, scope, opts);
          if (condIr && condIr.type !== "Bool") {
            err("E_TYPE", `'if' condition must have type 'Bool', got '${condIr.type}'`, condIr.span, ownerId);
          }
          if (thenIr && elseIr && thenIr.type !== elseIr.type) {
            err(
              "E_TYPE",
              `'if' branches must have matching types: 'then' has '${thenIr.type}', 'else' has '${elseIr.type}'`,
              elseIr.span,
              ownerId,
            );
            return null;
          }
          if (!condIr || !thenIr || !elseIr || condIr.type !== "Bool") return null;
          return {
            kind: "If",
            condition: condIr,
            thenBranch: thenIr,
            elseBranch: elseIr,
            type: thenIr.type,
            span: expr.span,
          };
        }
      }
    };

    const reqIrs: ExprIr[] = [];
    for (const req of decl.requires) {
      const ir = checkExpr(req.predicate, env, { inContract: true, allowResult: false });
      if (ir) {
        if (ir.type !== "Bool") {
          err("E_TYPE", `'requires' predicate must have type 'Bool', got '${ir.type}'`, ir.span, ownerId);
        } else {
          reqIrs.push(ir);
        }
      }
    }

    const ensIrs: ExprIr[] = [];
    for (const ens of decl.ensures) {
      const ir = checkExpr(ens.predicate, env, { inContract: true, allowResult: true });
      if (ir) {
        if (ir.type !== "Bool") {
          err("E_TYPE", `'ensures' predicate must have type 'Bool', got '${ir.type}'`, ir.span, ownerId);
        } else {
          ensIrs.push(ir);
        }
      }
    }

    const bodyIr = checkExpr(decl.body.expr, env, { inContract: false, allowResult: false });
    if (bodyIr && bodyIr.type !== sig.returnType) {
      err(
        "E_TYPE",
        `Body of '${decl.name}' has type '${bodyIr.type}', expected declared return type '${sig.returnType}'`,
        bodyIr.span,
        ownerId,
      );
    }

    for (const b of env.values()) {
      if (b.isParam && !b.used) {
        warn("E_UNUSED_BINDING", `Unused parameter '${b.name}' in function '${decl.name}'`, b.span, ownerId);
      }
    }

    if (bodyIr && bodyIr.type === sig.returnType) {
      irFunctions.push({
        fnId: sig.fnId,
        name: sig.name,
        exported: exportedNames.has(sig.name),
        ownerId,
        params: irParams,
        returnType: sig.returnType,
        requires: reqIrs,
        ensures: ensIrs,
        body: bodyIr,
        span: decl.span,
      });
    }
  }

  const hasErrors = diagnostics.some((d) => d.severity === "error");
  if (hasErrors) {
    return { ir: null, diagnostics };
  }

  return {
    ir: {
      file: cst.file,
      moduleName: cst.moduleDecl.name,
      exports: [...exportedNames.keys()],
      functions: irFunctions,
    },
    diagnostics,
  };
}

function checkPrimitiveCall(
  op: PrimitiveOp,
  args: ExprIr[],
  span: ByteSpan,
  ownerId: string | undefined,
  err: (code: Diagnostic["code"], message: string, span?: ByteSpan, ownerId?: string) => void,
): ExprIr | null {
  switch (op) {
    case "+":
    case "*": {
      if (args.length !== 2) {
        err("E_ARITY", `Operator '${op}' expects 2 arguments, got ${args.length}`, span, ownerId);
        return null;
      }
      for (const a of args) {
        if (a.type !== "Int") {
          err("E_TYPE", `Operator '${op}' requires 'Int' operands, got '${a.type}'`, a.span, ownerId);
          return null;
        }
      }
      return { kind: "PrimCall", op, args, type: "Int", span };
    }
    case "-": {
      if (args.length !== 1 && args.length !== 2) {
        err("E_ARITY", `Operator '-' expects 1 or 2 arguments, got ${args.length}`, span, ownerId);
        return null;
      }
      for (const a of args) {
        if (a.type !== "Int") {
          err("E_TYPE", `Operator '-' requires 'Int' operands, got '${a.type}'`, a.span, ownerId);
          return null;
        }
      }
      return { kind: "PrimCall", op, args, type: "Int", span };
    }
    case "<":
    case "<=":
    case ">":
    case ">=": {
      if (args.length !== 2) {
        err("E_ARITY", `Operator '${op}' expects 2 arguments, got ${args.length}`, span, ownerId);
        return null;
      }
      for (const a of args) {
        if (a.type !== "Int") {
          err("E_TYPE", `Operator '${op}' requires 'Int' operands, got '${a.type}'`, a.span, ownerId);
          return null;
        }
      }
      return { kind: "PrimCall", op, args, type: "Bool", span };
    }
    case "=":
    case "!=": {
      if (args.length !== 2) {
        err("E_ARITY", `Operator '${op}' expects 2 arguments, got ${args.length}`, span, ownerId);
        return null;
      }
      if (args[0]!.type !== args[1]!.type) {
        err(
          "E_TYPE",
          `Operator '${op}' requires matching operand types, got '${args[0]!.type}' and '${args[1]!.type}'`,
          args[1]!.span,
          ownerId,
        );
        return null;
      }
      return { kind: "PrimCall", op, args, type: "Bool", span };
    }
    case "not": {
      if (args.length !== 1) {
        err("E_ARITY", `Operator 'not' expects 1 argument, got ${args.length}`, span, ownerId);
        return null;
      }
      if (args[0]!.type !== "Bool") {
        err("E_TYPE", `Operator 'not' requires a 'Bool' operand, got '${args[0]!.type}'`, args[0]!.span, ownerId);
        return null;
      }
      return { kind: "PrimCall", op, args, type: "Bool", span };
    }
    case "and":
    case "or": {
      if (args.length < 2) {
        err("E_ARITY", `Operator '${op}' expects at least 2 arguments, got ${args.length}`, span, ownerId);
        return null;
      }
      for (const a of args) {
        if (a.type !== "Bool") {
          err("E_TYPE", `Operator '${op}' requires 'Bool' operands, got '${a.type}'`, a.span, ownerId);
          return null;
        }
      }
      return { kind: "PrimCall", op, args, type: "Bool", span };
    }
    case "string-length": {
      if (args.length !== 1) {
        err("E_ARITY", `Primitive 'string-length' expects 1 argument, got ${args.length}`, span, ownerId);
        return null;
      }
      if (args[0]!.type !== "String") {
        err("E_TYPE", `Primitive 'string-length' requires a 'String' argument, got '${args[0]!.type}'`, args[0]!.span, ownerId);
        return null;
      }
      return { kind: "PrimCall", op, args, type: "Int", span };
    }
    case "string-append": {
      if (args.length !== 2) {
        err("E_ARITY", `Primitive 'string-append' expects 2 arguments, got ${args.length}`, span, ownerId);
        return null;
      }
      for (const a of args) {
        if (a.type !== "String") {
          err("E_TYPE", `Primitive 'string-append' requires 'String' arguments, got '${a.type}'`, a.span, ownerId);
          return null;
        }
      }
      return { kind: "PrimCall", op, args, type: "String", span };
    }
  }
}
