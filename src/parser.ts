import type {
  BodyClauseCst,
  ContractClauseCst,
  DeclCst,
  DefnDeclCst,
  ExportDeclCst,
  ExprCst,
  IdClauseCst,
  ModuleCst,
  ModuleDeclCst,
  ParamCst,
  TypeCst,
} from "./cst.js";
import { LineIndex, makeDiagnostic, type ByteSpan, type Diagnostic } from "./diagnostics.js";
import { lex, type Token } from "./lexer.js";
import type { BuildProfile } from "./profile.js";

export interface ParseResult {
  cst: ModuleCst | null;
  lineIndex: LineIndex | null;
  text: string;
  diagnostics: Diagnostic[];
}

interface LogicalLine {
  indent: number;
  tokens: Token[];
  spansMultiplePhysicalLines: boolean;
  children: LogicalLine[];
}

function mergeSpan(a: ByteSpan, b: ByteSpan): ByteSpan {
  return {
    file: a.file,
    startByte: a.startByte,
    endByte: b.endByte,
    startLine: a.startLine,
    startColumn: a.startColumn,
    endLine: b.endLine,
    endColumn: b.endColumn,
  };
}

function buildLogicalLines(
  tokens: Token[],
  profile: BuildProfile,
  diagnostics: Diagnostic[],
): LogicalLine[] {
  const flatLines: LogicalLine[] = [];
  let current: LogicalLine | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;

  for (const tok of tokens) {
    if (tok.firstOnLine && parenDepth === 0 && bracketDepth === 0) {
      current = {
        indent: tok.lineIndent,
        tokens: [tok],
        spansMultiplePhysicalLines: false,
        children: [],
      };
      flatLines.push(current);
    } else {
      if (!current) {
        current = {
          indent: tok.lineIndent,
          tokens: [tok],
          spansMultiplePhysicalLines: false,
          children: [],
        };
        flatLines.push(current);
      } else {
        if (tok.firstOnLine) {
          current.spansMultiplePhysicalLines = true;
        }
        current.tokens.push(tok);
      }
    }

    if (tok.kind === "lparen") {
      parenDepth += 1;
      if (parenDepth + bracketDepth > profile.maxSyntaxNesting) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LIMIT",
            severity: "error",
            message: `Delimiter nesting exceeds maxSyntaxNesting (${profile.maxSyntaxNesting})`,
            span: tok.span,
          }),
        );
      }
    } else if (tok.kind === "rparen") {
      if (parenDepth === 0) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_SYNTAX",
            severity: "error",
            message: "Unexpected closing ')'",
            span: tok.span,
          }),
        );
      } else {
        parenDepth -= 1;
      }
    } else if (tok.kind === "lbracket") {
      bracketDepth += 1;
      if (parenDepth + bracketDepth > profile.maxSyntaxNesting) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LIMIT",
            severity: "error",
            message: `Delimiter nesting exceeds maxSyntaxNesting (${profile.maxSyntaxNesting})`,
            span: tok.span,
          }),
        );
      }
    } else if (tok.kind === "rbracket") {
      if (bracketDepth === 0) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_SYNTAX",
            severity: "error",
            message: "Unexpected closing ']'",
            span: tok.span,
          }),
        );
      } else {
        bracketDepth -= 1;
      }
    }
  }

  if (parenDepth > 0 || bracketDepth > 0) {
    const last = tokens[tokens.length - 1];
    diagnostics.push(
      makeDiagnostic({
        code: "E_SYNTAX",
        severity: "error",
        message: parenDepth > 0 ? "Unclosed '('" : "Unclosed '['",
        span: last?.span,
      }),
    );
  }

  // Build indent tree enforcing exact 2-space increments and valid dedents
  const roots: LogicalLine[] = [];
  const stack: LogicalLine[] = [];

  for (const line of flatLines) {
    const firstTok = line.tokens[0]!;
    if (line.indent % 2 !== 0) {
      diagnostics.push(
        makeDiagnostic({
          code: "E_LAYOUT",
          severity: "error",
          message: `Invalid indentation (${line.indent} spaces); indentation must be a multiple of 2 spaces`,
          span: firstTok.span,
        }),
      );
      continue;
    }

    if (stack.length === 0) {
      if (line.indent !== 0) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LAYOUT",
            severity: "error",
            message: "Top-level declarations must start at column 1 (0 spaces)",
            span: firstTok.span,
          }),
        );
        continue;
      }
      roots.push(line);
      stack.push(line);
      continue;
    }

    const top = stack[stack.length - 1]!;
    if (line.indent === top.indent) {
      stack.pop();
      if (stack.length === 0) {
        roots.push(line);
      } else {
        stack[stack.length - 1]!.children.push(line);
      }
      stack.push(line);
    } else if (line.indent === top.indent + 2) {
      if (stack.length + 1 > profile.maxSyntaxNesting) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LIMIT",
            severity: "error",
            message: `Layout nesting exceeds maxSyntaxNesting (${profile.maxSyntaxNesting})`,
            span: firstTok.span,
          }),
        );
        continue;
      }
      top.children.push(line);
      stack.push(line);
    } else if (line.indent > top.indent + 2) {
      diagnostics.push(
        makeDiagnostic({
          code: "E_LAYOUT",
          severity: "error",
          message: `Unexpected indentation jump from ${top.indent} to ${line.indent} spaces; child blocks must increase by exactly 2 spaces`,
          span: firstTok.span,
        }),
      );
    } else {
      // Dedent: must match an active open level
      while (stack.length > 0 && stack[stack.length - 1]!.indent > line.indent) {
        stack.pop();
      }
      if (stack.length === 0 || stack[stack.length - 1]!.indent !== line.indent) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LAYOUT",
            severity: "error",
            message: `Dedent to ${line.indent} spaces does not match any enclosing block level`,
            span: firstTok.span,
          }),
        );
        continue;
      }
      stack.pop();
      if (stack.length === 0) {
        roots.push(line);
      } else {
        stack[stack.length - 1]!.children.push(line);
      }
      stack.push(line);
    }
  }

  return roots;
}

class Parser {
  constructor(
    private readonly file: string,
    private readonly profile: BuildProfile,
    readonly diagnostics: Diagnostic[],
  ) {}

  private err(code: Diagnostic["code"], message: string, span?: ByteSpan): void {
    this.diagnostics.push(makeDiagnostic({ code, severity: "error", message, span }));
  }

  parseModule(tokens: Token[], trailingTrivia: string): ModuleCst | null {
    const roots = buildLogicalLines(tokens, this.profile, this.diagnostics);
    if (roots.length === 0) {
      if (this.diagnostics.length === 0) {
        this.err("E_SYNTAX", "Empty source file; expected 'module <name>' declaration");
      }
      return null;
    }

    let idx = 0;
    const first = roots[0]!;
    const moduleDecl = this.parseModuleDecl(first);
    if (!moduleDecl) return null;
    idx += 1;

    const exports: ExportDeclCst[] = [];
    const declarations: DeclCst[] = [];
    let phase: "imports" | "exports" | "decls" = "imports";

    for (; idx < roots.length; idx++) {
      const line = roots[idx]!;
      const head = line.tokens[0]!;
      if (head.kind === "name" && head.raw === "module") {
        this.err("E_SYNTAX", "Only one 'module' declaration is permitted per file", head.span);
        continue;
      }
      if (head.kind === "name" && head.raw === "use") {
        if (phase !== "imports") {
          this.err("E_SYNTAX", "'use' declarations must precede exports and declarations", head.span);
        } else {
          this.err("E_UNSUPPORTED", "'use' imports are not supported in Stage 1 single-file profile", head.span);
        }
        continue;
      }
      if (head.kind === "name" && head.raw === "export") {
        if (phase === "decls") {
          this.err("E_SYNTAX", "'export' declarations must precede value/type declarations", head.span);
          continue;
        }
        phase = "exports";
        const exp = this.parseExportDecl(line);
        if (exp) exports.push(exp);
        continue;
      }
      phase = "decls";
      if (head.kind === "name" && (head.raw === "record" || head.raw === "enum" || head.raw === "defadapter" || head.raw === "example")) {
        this.err("E_UNSUPPORTED", `'${head.raw}' declarations are not supported in Stage 1`, head.span);
        continue;
      }
      if (head.kind === "name" && head.raw === "defn") {
        const defn = this.parseDefn(line);
        if (defn) declarations.push(defn);
        continue;
      }
      this.err("E_SYNTAX", `Unexpected top-level form '${head.raw}'`, head.span);
    }

    const lastTok = tokens[tokens.length - 1]!;
    const firstTok = tokens[0]!;
    return {
      kind: "Module",
      file: this.file,
      tokens,
      trailingTrivia,
      moduleDecl,
      exports,
      declarations,
      span: mergeSpan(firstTok.span, lastTok.span),
    };
  }

  private parseModuleDecl(line: LogicalLine): ModuleDeclCst | null {
    const [kw, nameTok, ...rest] = line.tokens;
    if (!kw || kw.kind !== "name" || kw.raw !== "module") {
      this.err("E_SYNTAX", "File must begin with 'module <name>'", kw?.span);
      return null;
    }
    if (line.children.length > 0) {
      this.err("E_LAYOUT", "'module' declaration cannot have child forms", line.children[0]!.tokens[0]!.span);
    }
    if (!nameTok || (nameTok.kind !== "name" && nameTok.kind !== "qualified_name")) {
      this.err("E_SYNTAX", "Expected module name after 'module'", nameTok?.span ?? kw.span);
      return null;
    }
    if (rest.length > 0) {
      this.err("E_SYNTAX", `Unexpected trailing token '${rest[0]!.raw}' in module declaration`, rest[0]!.span);
    }
    return {
      kind: "ModuleDecl",
      keywordToken: kw,
      nameToken: nameTok,
      name: nameTok.raw,
      span: mergeSpan(kw.span, nameTok.span),
    };
  }

  private parseExportDecl(line: LogicalLine): ExportDeclCst | null {
    const [kw, ...nameTokens] = line.tokens;
    if (!kw) return null;
    if (line.children.length > 0) {
      this.err("E_LAYOUT", "'export' declaration cannot have child forms", line.children[0]!.tokens[0]!.span);
    }
    if (nameTokens.length === 0) {
      this.err("E_SYNTAX", "'export' requires at least one declaration name", kw.span);
      return null;
    }
    const names: string[] = [];
    for (const tok of nameTokens) {
      if (tok.kind !== "name") {
        this.err("E_SYNTAX", `Invalid export name '${tok.raw}'`, tok.span);
        return null;
      }
      names.push(tok.raw);
    }
    return {
      kind: "ExportDecl",
      keywordToken: kw,
      nameTokens,
      names,
      span: mergeSpan(kw.span, nameTokens[nameTokens.length - 1]!.span),
    };
  }

  private parseTypeFromSlice(tokens: Token[], start: number): { type: TypeCst; next: number } | null {
    const tok = tokens[start];
    if (!tok || (tok.kind !== "name" && tok.kind !== "qualified_name")) {
      this.err("E_SYNTAX", "Expected type name", tok?.span);
      return null;
    }
    let pos = start + 1;
    const args: TypeCst[] = [];
    let endSpan = tok.span;
    if (pos < tokens.length && tokens[pos]!.kind === "operator" && tokens[pos]!.raw === "<") {
      pos += 1;
      // Parse generic type arguments (including Fn<[...], R> bracket list)
      while (pos < tokens.length) {
        if (tokens[pos]!.kind === "lbracket") {
          pos += 1;
          while (pos < tokens.length && tokens[pos]!.kind !== "rbracket") {
            const inner = this.parseTypeFromSlice(tokens, pos);
            if (!inner) return null;
            args.push(inner.type);
            pos = inner.next;
            if (pos < tokens.length && tokens[pos]!.kind === "comma") {
              pos += 1;
              if (pos < tokens.length && tokens[pos]!.kind === "rbracket") {
                this.err("E_SYNTAX", "Trailing comma is not permitted in type parameter list", tokens[pos]!.span);
                return null;
              }
            }
          }
          if (pos >= tokens.length || tokens[pos]!.kind !== "rbracket") {
            this.err("E_SYNTAX", "Expected ']' in function type", tokens[pos - 1]?.span);
            return null;
          }
          pos += 1;
        } else {
          const arg = this.parseTypeFromSlice(tokens, pos);
          if (!arg) return null;
          args.push(arg.type);
          pos = arg.next;
        }
        if (pos < tokens.length && tokens[pos]!.kind === "comma") {
          pos += 1;
          continue;
        }
        break;
      }
      if (pos >= tokens.length || tokens[pos]!.kind !== "operator" || tokens[pos]!.raw !== ">") {
        this.err("E_SYNTAX", "Expected '>' closing generic type arguments", tokens[pos]?.span ?? tok.span);
        return null;
      }
      endSpan = tokens[pos]!.span;
      pos += 1;
    }
    return {
      type: {
        kind: "TypeRef",
        nameToken: tok,
        name: tok.raw,
        args,
        span: mergeSpan(tok.span, endSpan),
      },
      next: pos,
    };
  }

  private parseDefn(line: LogicalLine): DefnDeclCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    if (line.spansMultiplePhysicalLines) {
      this.err("E_SYNTAX", "'defn' header must fit on a single physical line", kw.span);
      return null;
    }
    const nameTok = toks[1];
    if (!nameTok || nameTok.kind !== "name") {
      this.err("E_SYNTAX", "Expected function name after 'defn'", nameTok?.span ?? kw.span);
      return null;
    }
    let pos = 2;
    if (!toks[pos] || toks[pos]!.kind !== "lbracket") {
      this.err("E_SYNTAX", "Expected '[' parameter list in 'defn' header", toks[pos]?.span ?? nameTok.span);
      return null;
    }
    pos += 1;

    const params: ParamCst[] = [];
    if (toks[pos]?.kind !== "rbracket") {
      while (pos < toks.length) {
        const pTok = toks[pos];
        if (!pTok || pTok.kind !== "annotation") {
          this.err("E_SYNTAX", "Expected parameter 'name: Type' in 'defn' parameter list", pTok?.span ?? kw.span);
          return null;
        }
        const pName = pTok.raw.slice(0, -1);
        pos += 1;
        const parsedType = this.parseTypeFromSlice(toks, pos);
        if (!parsedType) return null;
        params.push({
          kind: "Param",
          nameToken: pTok,
          name: pName,
          type: parsedType.type,
          span: mergeSpan(pTok.span, parsedType.type.span),
        });
        pos = parsedType.next;
        if (toks[pos]?.kind === "comma") {
          pos += 1;
          if (toks[pos]?.kind === "rbracket") {
            this.err("E_SYNTAX", "Trailing comma is not permitted in parameter list", toks[pos]!.span);
            return null;
          }
          continue;
        }
        break;
      }
    }

    if (!toks[pos] || toks[pos]!.kind !== "rbracket") {
      this.err("E_SYNTAX", "Expected ']' closing parameter list", toks[pos]?.span ?? kw.span);
      return null;
    }
    pos += 1;

    if (!toks[pos] || toks[pos]!.kind !== "arrow") {
      this.err("E_SYNTAX", "Expected '->' return type in 'defn' header", toks[pos]?.span ?? kw.span);
      return null;
    }
    pos += 1;

    const retParsed = this.parseTypeFromSlice(toks, pos);
    if (!retParsed) return null;
    pos = retParsed.next;

    if (!toks[pos] || toks[pos]!.kind !== "bang") {
      this.err("E_SYNTAX", "Expected '!' effect annotation in 'defn' header", toks[pos]?.span ?? retParsed.type.span);
      return null;
    }
    pos += 1;

    const effTok = toks[pos];
    if (!effTok) {
      this.err("E_SYNTAX", "Expected 'pure' or effect list after '!'", toks[pos - 1]!.span);
      return null;
    }
    if (effTok.kind === "lbracket") {
      if (toks[pos + 1]?.kind === "rbracket") {
        this.err("E_SYNTAX", "'! []' is invalid; use '! pure' for pure functions", effTok.span);
        return null;
      }
      this.err("E_UNSUPPORTED", "Nonempty effect sets are not supported in Stage 1", effTok.span);
      return null;
    }
    if (effTok.kind !== "name" || effTok.raw !== "pure") {
      this.err("E_SYNTAX", `Expected 'pure' after '!', found '${effTok.raw}'`, effTok.span);
      return null;
    }
    pos += 1;
    if (pos < toks.length) {
      this.err("E_SYNTAX", `Unexpected trailing token '${toks[pos]!.raw}' in 'defn' header`, toks[pos]!.span);
      return null;
    }

    // Parse clauses in strict order: id? -> requires* -> ensures* -> body
    let clausePhase: "id" | "requires" | "ensures" | "done" = "id";
    let idClause: IdClauseCst | undefined;
    const requires: ContractClauseCst[] = [];
    const ensures: ContractClauseCst[] = [];
    let bodyClause: BodyClauseCst | undefined;

    for (const child of line.children) {
      const cHead = child.tokens[0]!;
      if (cHead.kind !== "name") {
        this.err("E_SYNTAX", `Unexpected clause '${cHead.raw}' inside 'defn'`, cHead.span);
        continue;
      }
      if (cHead.raw === "id") {
        if (clausePhase !== "id" || idClause) {
          this.err("E_SYNTAX", "'id' clause must appear at most once and before contracts/body", cHead.span);
          continue;
        }
        if (child.children.length > 0) {
          this.err("E_LAYOUT", "'id' clause cannot have child forms", child.children[0]!.tokens[0]!.span);
        }
        const valTok = child.tokens[1];
        if (!valTok || valTok.kind !== "string" || child.tokens.length !== 2) {
          this.err("E_SYNTAX", "'id' clause must be 'id \"UUID\"'", valTok?.span ?? cHead.span);
          continue;
        }
        idClause = {
          kind: "IdClause",
          keywordToken: cHead,
          valueToken: valTok,
          value: valTok.stringValue!,
          span: mergeSpan(cHead.span, valTok.span),
        };
        clausePhase = "requires";
        continue;
      }

      if (cHead.raw === "requires") {
        if (clausePhase === "ensures" || clausePhase === "done") {
          this.err("E_SYNTAX", "'requires' clauses must precede 'ensures' and 'body'", cHead.span);
          continue;
        }
        clausePhase = "requires";
        const pred = this.parseContractClause(child, "RequiresClause");
        if (pred) requires.push(pred);
        continue;
      }

      if (cHead.raw === "ensures") {
        if (clausePhase === "done") {
          this.err("E_SYNTAX", "'ensures' clauses must precede 'body'", cHead.span);
          continue;
        }
        clausePhase = "ensures";
        const pred = this.parseContractClause(child, "EnsuresClause");
        if (pred) ensures.push(pred);
        continue;
      }

      if (cHead.raw === "body") {
        if (clausePhase === "done" || bodyClause) {
          this.err("E_SYNTAX", "Duplicate 'body' clause in 'defn'", cHead.span);
          continue;
        }
        clausePhase = "done";
        if (child.tokens.length > 1) {
          this.err("E_SYNTAX", "'body' marker cannot have inline tokens; indent the body expression on the next line", child.tokens[1]!.span);
          continue;
        }
        if (child.children.length !== 1) {
          this.err("E_LAYOUT", "'body' must contain exactly one indented expression", cHead.span);
          continue;
        }
        const expr = this.parseLineExpr(child.children[0]!);
        if (expr) {
          bodyClause = {
            kind: "BodyClause",
            keywordToken: cHead,
            expr,
            span: mergeSpan(cHead.span, expr.span),
          };
        }
        continue;
      }

      this.err("E_SYNTAX", `Unknown 'defn' clause '${cHead.raw}'`, cHead.span);
    }

    if (!bodyClause) {
      if (this.diagnostics.length === 0) {
        this.err("E_SYNTAX", `'defn ${nameTok.raw}' is missing mandatory 'body' clause`, kw.span);
      }
      return null;
    }

    return {
      kind: "DefnDecl",
      keywordToken: kw,
      nameToken: nameTok,
      name: nameTok.raw,
      params,
      returnType: retParsed.type,
      effect: { kind: "pure", token: effTok },
      idClause,
      requires,
      ensures,
      body: bodyClause,
      span: mergeSpan(kw.span, bodyClause.span),
    };
  }

  private parseContractClause(
    line: LogicalLine,
    kind: "RequiresClause" | "EnsuresClause",
  ): ContractClauseCst | null {
    const kw = line.tokens[0]!;
    const hasInline = line.tokens.length > 1;
    const hasChild = line.children.length > 0;

    if (hasInline && hasChild) {
      this.err("E_SYNTAX", `'${kw.raw}' accepts either an inline expression or one indented child expression, not both`, kw.span);
      return null;
    }
    if (!hasInline && !hasChild) {
      this.err("E_SYNTAX", `'${kw.raw}' requires a Bool predicate expression`, kw.span);
      return null;
    }
    let predicate: ExprCst | null;
    if (hasInline) {
      predicate = this.parsePrefixTokens(line.tokens.slice(1));
    } else {
      if (line.children.length !== 1) {
        this.err("E_LAYOUT", `'${kw.raw}' must contain exactly one child expression`, kw.span);
        return null;
      }
      predicate = this.parseLineExpr(line.children[0]!);
    }
    if (!predicate) return null;
    return {
      kind,
      keywordToken: kw,
      predicate,
      span: mergeSpan(kw.span, predicate.span),
    };
  }

  private parseLineExpr(line: LogicalLine): ExprCst | null {
    const head = line.tokens[0]!;

    // Explicit Stage 2+ special forms
    if (
      head.kind === "name" &&
      (head.raw === "cond" || head.raw === "match" || head.raw === "fn" || head.raw === "field" || head.raw === "with")
    ) {
      this.err("E_UNSUPPORTED", `'${head.raw}' is not supported in Stage 1`, head.span);
      return null;
    }

    if (head.kind === "name" && head.raw === "let") {
      return this.parseLetLine(line);
    }

    if (head.kind === "name" && head.raw === "if") {
      return this.parseIfLine(line);
    }

    // Parse inline expression items
    const items = this.parseInlineItems(line.tokens);
    if (!items) return null;

    if (items.length === 1 && line.children.length === 0) {
      return items[0]!;
    }

    // Application line: first inline expr is callee, rest + children are operands
    const callee = items[0]!;
    const args: ExprCst[] = items.slice(1);
    for (const child of line.children) {
      const childExpr = this.parseLineExpr(child);
      if (!childExpr) return null;
      args.push(childExpr);
    }
    const lastSpan = args.length > 0 ? args[args.length - 1]!.span : callee.span;
    return {
      kind: "CallExpr",
      parenthesized: false,
      callee,
      args,
      span: mergeSpan(callee.span, lastSpan),
    };
  }

  private parseLetLine(line: LogicalLine): ExprCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    const bindTok = toks[1];
    if (!bindTok) {
      this.err("E_SYNTAX", "Expected binding name after 'let'", kw.span);
      return null;
    }

    let name: string;
    let typeAnnotation: TypeCst | undefined;
    let pos = 2;

    if (bindTok.kind === "annotation") {
      name = bindTok.raw.slice(0, -1);
      const parsedType = this.parseTypeFromSlice(toks, pos);
      if (!parsedType) return null;
      typeAnnotation = parsedType.type;
      pos = parsedType.next;
    } else if (bindTok.kind === "name") {
      name = bindTok.raw;
    } else {
      this.err("E_SYNTAX", `Expected binding name after 'let', found '${bindTok.raw}'`, bindTok.span);
      return null;
    }

    const eqTok = toks[pos];
    if (!eqTok || eqTok.kind !== "operator" || eqTok.raw !== "=") {
      this.err("E_SYNTAX", "Expected '=' in 'let' header", eqTok?.span ?? bindTok.span);
      return null;
    }
    pos += 1;

    const rest = toks.slice(pos);
    if (rest.length > 0) {
      // Inline initializer: exactly 1 child (body)
      if (line.children.length !== 1) {
        this.err("E_LAYOUT", "Inline 'let' requires exactly one indented body expression", kw.span);
        return null;
      }
      const init = this.parsePrefixTokens(rest);
      const body = this.parseLineExpr(line.children[0]!);
      if (!init || !body) return null;
      return {
        kind: "LetExpr",
        keywordToken: kw,
        nameToken: bindTok,
        name,
        typeAnnotation,
        blockInit: false,
        init,
        body,
        span: mergeSpan(kw.span, body.span),
      };
    } else {
      // Block-valued initializer: exactly 2 children (init, body)
      if (line.children.length !== 2) {
        this.err("E_LAYOUT", "Block-valued 'let ... =' requires exactly two child expressions (initializer, then body)", kw.span);
        return null;
      }
      const init = this.parseLineExpr(line.children[0]!);
      const body = this.parseLineExpr(line.children[1]!);
      if (!init || !body) return null;
      return {
        kind: "LetExpr",
        keywordToken: kw,
        nameToken: bindTok,
        name,
        typeAnnotation,
        blockInit: true,
        init,
        body,
        span: mergeSpan(kw.span, body.span),
      };
    }
  }

  private parseIfLine(line: LogicalLine): ExprCst | null {
    const kw = line.tokens[0]!;
    const condTokens = line.tokens.slice(1);
    if (condTokens.length === 0) {
      this.err("E_SYNTAX", "'if' requires an inline condition expression", kw.span);
      return null;
    }
    if (line.children.length !== 2) {
      this.err("E_LAYOUT", "'if' requires exactly two indented branch expressions (then and else)", kw.span);
      return null;
    }
    const condition = this.parsePrefixTokens(condTokens);
    const thenBranch = this.parseLineExpr(line.children[0]!);
    const elseBranch = this.parseLineExpr(line.children[1]!);
    if (!condition || !thenBranch || !elseBranch) return null;
    return {
      kind: "IfExpr",
      keywordToken: kw,
      condition,
      thenBranch,
      elseBranch,
      span: mergeSpan(kw.span, elseBranch.span),
    };
  }

  private parsePrefixTokens(tokens: Token[]): ExprCst | null {
    const items = this.parseInlineItems(tokens);
    if (!items || items.length === 0) return null;
    if (items.length === 1) return items[0]!;
    const callee = items[0]!;
    const args = items.slice(1);
    return {
      kind: "CallExpr",
      parenthesized: false,
      callee,
      args,
      span: mergeSpan(callee.span, args[args.length - 1]!.span),
    };
  }

  private parseInlineItems(tokens: Token[]): ExprCst[] | null {
    const items: ExprCst[] = [];
    let pos = 0;
    while (pos < tokens.length) {
      const parsed = this.parseInlineItem(tokens, pos);
      if (!parsed) return null;
      items.push(parsed.expr);
      pos = parsed.next;
    }
    return items;
  }

  private parseInlineItem(tokens: Token[], start: number): { expr: ExprCst; next: number } | null {
    const tok = tokens[start]!;
    if (tok.kind === "int") {
      return { expr: { kind: "IntLitExpr", token: tok, value: tok.intValue!, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "bool") {
      return { expr: { kind: "BoolLitExpr", token: tok, value: tok.boolValue!, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "string") {
      return {
        expr: {
          kind: "StringLitExpr",
          token: tok,
          value: tok.stringValue!,
          scalarCount: tok.scalarCount!,
          span: tok.span,
        },
        next: start + 1,
      };
    }
    if (tok.kind === "unit") {
      this.err("E_UNSUPPORTED", "'unit' literal is not supported in Stage 1", tok.span);
      return null;
    }
    if (tok.kind === "lbracket") {
      this.err("E_UNSUPPORTED", "Vector literals '[...]' are not supported in Stage 1", tok.span);
      return null;
    }
    if (tok.kind === "keyword") {
      this.err("E_UNSUPPORTED", `Keyword '${tok.raw}' (records/fields) is not supported in Stage 1`, tok.span);
      return null;
    }
    if (tok.kind === "name" || tok.kind === "operator" || tok.kind === "qualified_name") {
      if (tok.kind === "name" && (tok.raw === "cond" || tok.raw === "match" || tok.raw === "fn" || tok.raw === "field" || tok.raw === "with")) {
        this.err("E_UNSUPPORTED", `'${tok.raw}' is not supported in Stage 1`, tok.span);
        return null;
      }
      return { expr: { kind: "RefExpr", token: tok, name: tok.raw, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "lparen") {
      const openTok = tok;
      let pos = start + 1;
      const inner: ExprCst[] = [];
      while (pos < tokens.length && tokens[pos]!.kind !== "rparen") {
        const nextTok = tokens[pos]!;
        if (
          inner.length === 0 &&
          nextTok.kind === "name" &&
          (nextTok.raw === "let" || nextTok.raw === "if" || nextTok.raw === "cond" || nextTok.raw === "match" || nextTok.raw === "fn")
        ) {
          this.err(
            "E_SYNTAX",
            `Layout special form '${nextTok.raw}' cannot be written inside source parentheses`,
            nextTok.span,
          );
          return null;
        }
        const item = this.parseInlineItem(tokens, pos);
        if (!item) return null;
        inner.push(item.expr);
        pos = item.next;
      }
      const closeTok = tokens[pos];
      if (!closeTok || closeTok.kind !== "rparen") {
        this.err("E_SYNTAX", "Expected ')' closing parenthesized call", openTok.span);
        return null;
      }
      if (inner.length === 0) {
        this.err("E_SYNTAX", "Empty '()' is not a valid expression", mergeSpan(openTok.span, closeTok.span));
        return null;
      }
      return {
        expr: {
          kind: "CallExpr",
          parenthesized: true,
          callee: inner[0]!,
          args: inner.slice(1),
          span: mergeSpan(openTok.span, closeTok.span),
        },
        next: pos + 1,
      };
    }

    this.err("E_SYNTAX", `Unexpected token '${tok.raw}' in expression`, tok.span);
    return null;
  }
}

export function parseSource(file: string, bytes: Uint8Array, profile: BuildProfile): ParseResult {
  const lexed = lex(file, bytes, profile);
  const diagnostics = [...lexed.diagnostics];
  if (diagnostics.length > 0 || !lexed.lineIndex) {
    return { cst: null, lineIndex: lexed.lineIndex, text: lexed.text, diagnostics };
  }
  const parser = new Parser(file, profile, diagnostics);
  const cst = parser.parseModule(lexed.tokens, lexed.trailingTrivia);
  return {
    cst: diagnostics.length === 0 ? cst : null,
    lineIndex: lexed.lineIndex,
    text: lexed.text,
    diagnostics,
  };
}
