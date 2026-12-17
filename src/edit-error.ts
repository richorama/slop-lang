import type { Diagnostic } from "./diagnostics.js";

export class EditError extends Error {
  constructor(message: string, readonly diagnostics: Diagnostic[] = []) {
    super(message);
  }
}
