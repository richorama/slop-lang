import { LineIndex, makeDiagnostic, type ByteSpan, type Diagnostic } from "./diagnostics.js";
import { intBitLength, type BuildProfile } from "./profile.js";

export type TokenKind =
  | "lparen"
  | "rparen"
  | "lbracket"
  | "rbracket"
  | "comma"
  | "arrow"
  | "bang"
  | "operator"
  | "int"
  | "percent"
  | "bool"
  | "unit"
  | "string"
  | "keyword"
  | "annotation"
  | "name"
  | "qualified_name";

export interface Token {
  kind: TokenKind;
  raw: string;
  leadingTrivia: string;
  span: ByteSpan;
  /** Leading space count of the physical line this token begins on */
  lineIndent: number;
  /** True if this is the first token on its physical line */
  firstOnLine: boolean;
  /** True if whitespace or a delimiter immediately preceded this token */
  hadWhitespaceBefore: boolean;
  intValue?: bigint;
  boolValue?: boolean;
  stringValue?: string;
  scalarCount?: number;
}

export interface LexResult {
  tokens: Token[];
  trailingTrivia: string;
  text: string;
  lineIndex: LineIndex | null;
  diagnostics: Diagnostic[];
}

function isAsciiLetter(ch: number): boolean {
  return (ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a);
}

function isAsciiDigit(ch: number): boolean {
  return ch >= 0x30 && ch <= 0x39;
}

function isNameContinue(ch: number): boolean {
  return isAsciiLetter(ch) || isAsciiDigit(ch) || ch === 0x5f /* _ */ || ch === 0x2d /* - */;
}

function isHexDigit(ch: number): boolean {
  return isAsciiDigit(ch) || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66);
}

function isDelimiterOrSpace(ch: number | undefined): boolean {
  if (ch === undefined) return true;
  return (
    ch === 0x20 ||
    ch === 0x0a ||
    ch === 0x0d ||
    ch === 0x09 ||
    ch === 0x28 /* ( */ ||
    ch === 0x29 /* ) */ ||
    ch === 0x5b /* [ */ ||
    ch === 0x5d /* ] */ ||
    ch === 0x2c /* , */ ||
    ch === 0x3b /* ; */ ||
    ch === 0x3c /* < */ ||
    ch === 0x3e /* > */ ||
    ch === 0x22 /* " */
  );
}

function utf8ByteLen(cp: number): number {
  return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
}

export function lex(file: string, bytes: Uint8Array, profile: BuildProfile, mode: "source" | "change" = "source"): LexResult {
  const diagnostics: Diagnostic[] = [];

  if (bytes.length > profile.maxSourceBytes) {
    diagnostics.push(
      makeDiagnostic({
        code: "E_LIMIT",
        severity: "error",
        message: `Source file exceeds maxSourceBytes (${profile.maxSourceBytes})`,
      }),
    );
    return { tokens: [], trailingTrivia: "", text: "", lineIndex: null, diagnostics };
  }

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    diagnostics.push(
      makeDiagnostic({
        code: "E_SYNTAX",
        severity: "error",
        message: "UTF-8 BOM is not permitted in slop-lang source files",
        span: {
          file,
          startByte: 0,
          endByte: 3,
          startLine: 1,
          startColumn: 1,
          endLine: 1,
          endColumn: 2,
        },
      }),
    );
    return { tokens: [], trailingTrivia: "", text: "", lineIndex: null, diagnostics };
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    diagnostics.push(
      makeDiagnostic({
        code: "E_SYNTAX",
        severity: "error",
        message: "Source file is not valid UTF-8",
      }),
    );
    return { tokens: [], trailingTrivia: "", text: "", lineIndex: null, diagnostics };
  }

  const lineIndex = new LineIndex(bytes, text);
  const tokens: Token[] = [];

  let i = 0; // UTF-16 index
  let bytePos = 0;
  let atLineStart = true;
  let currentLineIndent = 0;
  let seenTokenOnLine = false;

  const advance = (): number => {
    const cp = text.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    bytePos += utf8ByteLen(cp);
    return cp;
  };

  let triviaStart = 0;
  let hadWhitespaceBefore = true;

  const flushTrivia = (): string => {
    const trivia = text.slice(triviaStart, i);
    triviaStart = i;
    return trivia;
  };

  while (i < text.length) {
    const ch = text.charCodeAt(i);

    // Spaces
    if (ch === 0x20) {
      hadWhitespaceBefore = true;
      if (atLineStart) {
        currentLineIndent += 1;
      }
      advance();
      continue;
    }

    // Tab outside string -> E_LAYOUT
    if (ch === 0x09) {
      const startByte = bytePos;
      advance();
      diagnostics.push(
        makeDiagnostic({
          code: "E_LAYOUT",
          severity: "error",
          message: "Tabs are not permitted outside string literals; use two-space indentation",
          span: lineIndex.span(file, startByte, bytePos),
        }),
      );
      hadWhitespaceBefore = true;
      continue;
    }

    // LF or CRLF
    if (ch === 0x0a) {
      advance();
      atLineStart = true;
      currentLineIndent = 0;
      seenTokenOnLine = false;
      hadWhitespaceBefore = true;
      continue;
    }

    if (ch === 0x0d) {
      const startByte = bytePos;
      advance();
      if (i < text.length && text.charCodeAt(i) === 0x0a) {
        advance();
      } else {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LAYOUT",
            severity: "error",
            message: "Bare CR line ending is not permitted; use LF or CRLF",
            span: lineIndex.span(file, startByte, bytePos),
          }),
        );
      }
      atLineStart = true;
      currentLineIndent = 0;
      seenTokenOnLine = false;
      hadWhitespaceBefore = true;
      continue;
    }

    // Comment `; ...` to end of line
    if (ch === 0x3b /* ; */) {
      hadWhitespaceBefore = true;
      while (i < text.length) {
        const c = text.charCodeAt(i);
        if (c === 0x0a || c === 0x0d) break;
        advance();
      }
      continue;
    }

    // We are at a real token!
    const leadingTrivia = flushTrivia();
    const firstOnLine = !seenTokenOnLine;
    const tokenLineIndent = currentLineIndent;
    const tokenHadWs = hadWhitespaceBefore;
    atLineStart = false;
    seenTokenOnLine = true;
    hadWhitespaceBefore = false;

    const tokStartIdx = i;
    const tokStartByte = bytePos;

    // Single-char delimiters
    if (ch === 0x28 || ch === 0x29 || ch === 0x5b || ch === 0x5d || ch === 0x2c || ch === 0x21) {
      if (ch === 0x21 && i + 1 < text.length && text.charCodeAt(i + 1) === 0x3d /* = */) {
        advance();
        advance();
        tokens.push({
          kind: "operator",
          raw: "!=",
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
        });
        triviaStart = i;
        continue;
      }
      advance();
      const kindMap: Record<number, TokenKind> = {
        0x28: "lparen",
        0x29: "rparen",
        0x5b: "lbracket",
        0x5d: "rbracket",
        0x2c: "comma",
        0x21: "bang",
      };
      tokens.push({
        kind: kindMap[ch]!,
        raw: text.slice(tokStartIdx, i),
        leadingTrivia,
        span: lineIndex.span(file, tokStartByte, bytePos),
        lineIndent: tokenLineIndent,
        firstOnLine,
        hadWhitespaceBefore: tokenHadWs,
      });
      triviaStart = i;
      continue;
    }

    // String literal (RFC 8259 + no unpaired surrogates)
    if (ch === 0x22 /* " */) {
      advance(); // consume opening "
      let value = "";
      let scalarCount = 0;
      let closed = false;
      let hasErr = false;

      while (i < text.length) {
        const c = text.charCodeAt(i);
        if (c === 0x22) {
          advance();
          closed = true;
          break;
        }
        if (c < 0x20) {
          // Raw control character (including raw newline/tab/CR)
          const errStart = bytePos;
          if (c === 0x0a || c === 0x0d) {
            diagnostics.push(
              makeDiagnostic({
                code: "E_STRING",
                severity: "error",
                message: "Unterminated string literal (raw line break inside string)",
                span: lineIndex.span(file, tokStartByte, bytePos),
              }),
            );
            hasErr = true;
            break;
          }
          advance();
          diagnostics.push(
            makeDiagnostic({
              code: "E_STRING",
              severity: "error",
              message: "Unescaped control character in string literal",
              span: lineIndex.span(file, errStart, bytePos),
            }),
          );
          hasErr = true;
          continue;
        }
        if (c === 0x5c /* \ */) {
          const escStart = bytePos;
          advance();
          if (i >= text.length) {
            diagnostics.push(
              makeDiagnostic({
                code: "E_STRING",
                severity: "error",
                message: "Unterminated escape sequence in string literal",
                span: lineIndex.span(file, escStart, bytePos),
              }),
            );
            hasErr = true;
            break;
          }
          const e = text.charCodeAt(i);
          if (e === 0x22) {
            advance();
            value += '"';
            scalarCount += 1;
          } else if (e === 0x5c) {
            advance();
            value += "\\";
            scalarCount += 1;
          } else if (e === 0x2f) {
            advance();
            value += "/";
            scalarCount += 1;
          } else if (e === 0x62) {
            advance();
            value += "\b";
            scalarCount += 1;
          } else if (e === 0x66) {
            advance();
            value += "\f";
            scalarCount += 1;
          } else if (e === 0x6e) {
            advance();
            value += "\n";
            scalarCount += 1;
          } else if (e === 0x72) {
            advance();
            value += "\r";
            scalarCount += 1;
          } else if (e === 0x74) {
            advance();
            value += "\t";
            scalarCount += 1;
          } else if (e === 0x75 /* u */) {
            advance();
            const hexStart = i;
            let hexOk = true;
            for (let k = 0; k < 4; k++) {
              if (i >= text.length || !isHexDigit(text.charCodeAt(i))) {
                hexOk = false;
                break;
              }
              advance();
            }
            if (!hexOk) {
              diagnostics.push(
                makeDiagnostic({
                  code: "E_STRING",
                  severity: "error",
                  message: "Invalid \\uXXXX escape in string literal",
                  span: lineIndex.span(file, escStart, bytePos),
                }),
              );
              hasErr = true;
              continue;
            }
            const codeUnit = Number.parseInt(text.slice(hexStart, hexStart + 4), 16);
            if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
              // High surrogate: must be immediately followed by \uYYYY low surrogate
              if (
                i + 5 < text.length &&
                text.charCodeAt(i) === 0x5c &&
                text.charCodeAt(i + 1) === 0x75 &&
                isHexDigit(text.charCodeAt(i + 2)) &&
                isHexDigit(text.charCodeAt(i + 3)) &&
                isHexDigit(text.charCodeAt(i + 4)) &&
                isHexDigit(text.charCodeAt(i + 5))
              ) {
                const lowUnit = Number.parseInt(text.slice(i + 2, i + 6), 16);
                if (lowUnit >= 0xdc00 && lowUnit <= 0xdfff) {
                  for (let k = 0; k < 6; k++) advance();
                  const cp = 0x10000 + ((codeUnit - 0xd800) << 10) + (lowUnit - 0xdc00);
                  value += String.fromCodePoint(cp);
                  scalarCount += 1;
                  continue;
                }
              }
              diagnostics.push(
                makeDiagnostic({
                  code: "E_STRING",
                  severity: "error",
                  message: "Unpaired high surrogate escape in string literal",
                  span: lineIndex.span(file, escStart, bytePos),
                }),
              );
              hasErr = true;
            } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
              diagnostics.push(
                makeDiagnostic({
                  code: "E_STRING",
                  severity: "error",
                  message: "Unpaired low surrogate escape in string literal",
                  span: lineIndex.span(file, escStart, bytePos),
                }),
              );
              hasErr = true;
            } else {
              value += String.fromCodePoint(codeUnit);
              scalarCount += 1;
            }
          } else {
            advance();
            diagnostics.push(
              makeDiagnostic({
                code: "E_STRING",
                severity: "error",
                message: "Unsupported escape sequence in string literal",
                span: lineIndex.span(file, escStart, bytePos),
              }),
            );
            hasErr = true;
          }
          continue;
        }

        const cp = advance();
        value += String.fromCodePoint(cp);
        scalarCount += 1;
      }

      if (!closed && !hasErr) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_STRING",
            severity: "error",
            message: "Unterminated string literal",
            span: lineIndex.span(file, tokStartByte, bytePos),
          }),
        );
      }

      tokens.push({
        kind: "string",
        raw: text.slice(tokStartIdx, i),
        leadingTrivia,
        span: lineIndex.span(file, tokStartByte, bytePos),
        lineIndent: tokenLineIndent,
        firstOnLine,
        hadWhitespaceBefore: tokenHadWs,
        stringValue: value,
        scalarCount,
      });
      triviaStart = i;
      continue;
    }

    // Keyword `:name`
    if (ch === 0x3a /* : */) {
      advance();
      if (i < text.length && isAsciiLetter(text.charCodeAt(i))) {
        while (i < text.length && isNameContinue(text.charCodeAt(i))) advance();
        tokens.push({
          kind: "keyword",
          raw: text.slice(tokStartIdx, i),
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
        });
      } else {
        diagnostics.push(
          makeDiagnostic({
            code: "E_SYNTAX",
            severity: "error",
            message: "Invalid keyword token; expected ':' followed by an ASCII name",
            span: lineIndex.span(file, tokStartByte, bytePos),
          }),
        );
      }
      triviaStart = i;
      continue;
    }

    // Arrow `->`, negative integer `-123`, or minus operator `-`
    if (ch === 0x2d /* - */) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 0x3e /* > */) {
        advance();
        advance();
        tokens.push({
          kind: "arrow",
          raw: "->",
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
        });
        triviaStart = i;
        continue;
      }
      if (i + 1 < text.length && isAsciiDigit(text.charCodeAt(i + 1))) {
        // Negative integer literal
        advance(); // consume -
        while (i < text.length && isAsciiDigit(text.charCodeAt(i))) advance();
        if (i < text.length && !isDelimiterOrSpace(text.charCodeAt(i))) {
          while (i < text.length && !isDelimiterOrSpace(text.charCodeAt(i))) advance();
          diagnostics.push(
            makeDiagnostic({
              code: "E_SYNTAX",
              severity: "error",
              message: `Malformed integer literal '${text.slice(tokStartIdx, i)}'`,
              span: lineIndex.span(file, tokStartByte, bytePos),
            }),
          );
          triviaStart = i;
          continue;
        }
        const raw = text.slice(tokStartIdx, i);
        if (!/^-?(0|[1-9][0-9]*)$/.test(raw)) {
          diagnostics.push(
            makeDiagnostic({
              code: "E_SYNTAX",
              severity: "error",
              message: `Invalid integer literal '${raw}' (leading zeros are not permitted)`,
              span: lineIndex.span(file, tokStartByte, bytePos),
            }),
          );
          triviaStart = i;
          continue;
        }
        const intVal = raw === "-0" ? 0n : BigInt(raw);
        if (intBitLength(intVal) > profile.maxIntLiteralBits) {
          diagnostics.push(
            makeDiagnostic({
              code: "E_LIMIT",
              severity: "error",
              message: `Integer literal exceeds maxIntLiteralBits (${profile.maxIntLiteralBits})`,
              span: lineIndex.span(file, tokStartByte, bytePos),
            }),
          );
        }
        tokens.push({
          kind: "int",
          raw,
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
          intValue: intVal,
        });
        triviaStart = i;
        continue;
      }
      // Plain `-` operator
      advance();
      tokens.push({
        kind: "operator",
        raw: "-",
        leadingTrivia,
        span: lineIndex.span(file, tokStartByte, bytePos),
        lineIndent: tokenLineIndent,
        firstOnLine,
        hadWhitespaceBefore: tokenHadWs,
      });
      triviaStart = i;
      continue;
    }

    // Operators: <=, >=, <, >, =, +, *
    if (
      ch === 0x3c /* < */ ||
      ch === 0x3e /* > */ ||
      ch === 0x3d /* = */ ||
      ch === 0x2b /* + */ ||
      ch === 0x2a /* * */
    ) {
      advance();
      if ((ch === 0x3c || ch === 0x3e) && i < text.length && text.charCodeAt(i) === 0x3d) {
        advance();
      }
      tokens.push({
        kind: "operator",
        raw: text.slice(tokStartIdx, i),
        leadingTrivia,
        span: lineIndex.span(file, tokStartByte, bytePos),
        lineIndent: tokenLineIndent,
        firstOnLine,
        hadWhitespaceBefore: tokenHadWs,
      });
      triviaStart = i;
      continue;
    }

    // Positive integer literal
    if (isAsciiDigit(ch)) {
      while (i < text.length && isAsciiDigit(text.charCodeAt(i))) advance();
      // Percentages are request syntax, never application literals.
      const percent = mode === "change" && text[i] === "%";
      if (percent) advance();
      if (i < text.length && !isDelimiterOrSpace(text.charCodeAt(i))) {
        while (i < text.length && !isDelimiterOrSpace(text.charCodeAt(i))) advance();
        diagnostics.push(
          makeDiagnostic({
            code: "E_SYNTAX",
            severity: "error",
            message: `Malformed integer literal '${text.slice(tokStartIdx, i)}'`,
            span: lineIndex.span(file, tokStartByte, bytePos),
          }),
        );
        triviaStart = i;
        continue;
      }
      const raw = text.slice(tokStartIdx, percent ? i - 1 : i);
      if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_SYNTAX",
            severity: "error",
            message: `Invalid integer literal '${raw}' (leading zeros are not permitted)`,
            span: lineIndex.span(file, tokStartByte, bytePos),
          }),
        );
        triviaStart = i;
        continue;
      }
      const intVal = BigInt(raw);
      if (intBitLength(intVal) > profile.maxIntLiteralBits) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LIMIT",
            severity: "error",
            message: `Integer literal exceeds maxIntLiteralBits (${profile.maxIntLiteralBits})`,
            span: lineIndex.span(file, tokStartByte, bytePos),
          }),
        );
      }
      tokens.push({
        kind: percent ? "percent" : "int",
        raw: percent ? `${raw}%` : raw,
        leadingTrivia,
        span: lineIndex.span(file, tokStartByte, bytePos),
        lineIndent: tokenLineIndent,
        firstOnLine,
        hadWhitespaceBefore: tokenHadWs,
        intValue: intVal,
      });
      triviaStart = i;
      continue;
    }

    // Name, qualified name, bool/unit, or annotation `name:`
    if (isAsciiLetter(ch)) {
      let isQualified = false;
      while (i < text.length && isNameContinue(text.charCodeAt(i))) advance();
      while (i < text.length && text.charCodeAt(i) === 0x2e /* . */) {
        isQualified = true;
        advance(); // consume .
        if (i >= text.length || !isAsciiLetter(text.charCodeAt(i))) {
          diagnostics.push(
            makeDiagnostic({
              code: "E_SYNTAX",
              severity: "error",
              message: "Invalid qualified name: expected ASCII identifier segment after '.'",
              span: lineIndex.span(file, tokStartByte, bytePos),
            }),
          );
          break;
        }
        while (i < text.length && isNameContinue(text.charCodeAt(i))) advance();
      }

      if (!isQualified && i < text.length && text.charCodeAt(i) === 0x3a /* : */) {
        advance(); // consume :
        const nextCh = i < text.length ? text.charCodeAt(i) : undefined;
        if (nextCh !== 0x20 && nextCh !== 0x0a && nextCh !== 0x0d && nextCh !== undefined) {
          diagnostics.push(
            makeDiagnostic({
              code: "E_SYNTAX",
              severity: "error",
              message: "Type annotation ':' must be followed by whitespace",
              span: lineIndex.span(file, tokStartByte, bytePos),
            }),
          );
        }
        tokens.push({
          kind: "annotation",
          raw: text.slice(tokStartIdx, i),
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
        });
        triviaStart = i;
        continue;
      }

      const raw = text.slice(tokStartIdx, i);
      if (!isQualified && (raw === "true" || raw === "false")) {
        tokens.push({
          kind: "bool",
          raw,
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
          boolValue: raw === "true",
        });
      } else if (!isQualified && raw === "unit") {
        tokens.push({
          kind: "unit",
          raw,
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
        });
      } else {
        tokens.push({
          kind: isQualified ? "qualified_name" : "name",
          raw,
          leadingTrivia,
          span: lineIndex.span(file, tokStartByte, bytePos),
          lineIndent: tokenLineIndent,
          firstOnLine,
          hadWhitespaceBefore: tokenHadWs,
        });
      }
      triviaStart = i;
      continue;
    }

    // Wildcard `_` or unexpected character
    if (ch === 0x5f /* _ */ && (i + 1 >= text.length || isDelimiterOrSpace(text.charCodeAt(i + 1)))) {
      advance();
      tokens.push({
        kind: "name",
        raw: "_",
        leadingTrivia,
        span: lineIndex.span(file, tokStartByte, bytePos),
        lineIndent: tokenLineIndent,
        firstOnLine,
        hadWhitespaceBefore: tokenHadWs,
      });
      triviaStart = i;
      continue;
    }

    advance();
    diagnostics.push(
      makeDiagnostic({
        code: "E_SYNTAX",
        severity: "error",
        message: `Unexpected character '${text.slice(tokStartIdx, i)}'`,
        span: lineIndex.span(file, tokStartByte, bytePos),
      }),
    );
    triviaStart = i;
  }

  const trailingTrivia = flushTrivia();
  return { tokens, trailingTrivia, text, lineIndex, diagnostics };
}
