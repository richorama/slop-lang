import type { RuntimeFailureCategory, RuntimeFailureCode } from "./diagnostics.js";

export interface Executable {
  slop: Record<string, (...args: unknown[]) => Promise<unknown>>;
  __slopExamples: { module?: string; label: string; run(trace?: FuelTrace): boolean }[];
}

export function runtimeFailure(error: unknown) {
  if (!(error instanceof Error) || error.name !== "SlopFailure") throw error;
  const failure = error as Error & { category: RuntimeFailureCategory; code: RuntimeFailureCode };
  return { outcome: failure.category, failureCode: failure.code };
}

export interface FuelLocation { file: string; line: number; column: number }
export interface Hotspot extends FuelLocation { ticks: number; vectorCopies: number; stack: FuelLocation[] }

// Only opt-in example measurements supply a trace. Keep locations, not source text or values.
class FuelTrace {
  readonly stack: FuelLocation[] = [];
  private readonly sites = new Map<string, Hotspot>();
  private used = 0;
  private vectorCopies = 0;
  private maxVectorLength = 0;
  private maxStringScalars = 0;
  private denied?: FuelLocation & { ticks: number };

  constructor(private readonly limit: number) {}

  charge(location: FuelLocation, ticks: number, remaining: number) {
    if (ticks > remaining) {
      this.denied = { ...location, ticks };
      return;
    }
    if (!ticks) return;
    this.used += ticks;
    const key = this.key(location);
    const site = this.sites.get(key);
    if (site) site.ticks += ticks;
    else this.sites.set(key, { ...location, ticks, vectorCopies: 0, stack: this.stack.slice(-12) });
  }

  private key(location: FuelLocation) {
    return `${location.file}:${location.line}:${location.column}`;
  }

  // The successful size preflight charged this site before any slots were copied.
  copied(location: FuelLocation, count: number) {
    this.vectorCopies += count;
    this.sites.get(this.key(location))!.vectorCopies += count;
  }

  vector(length: number) { this.maxVectorLength = Math.max(this.maxVectorLength, length); }
  string(scalars: number) { this.maxStringScalars = Math.max(this.maxStringScalars, scalars); }

  report() {
    const hotspots = [...this.sites.values()].sort((a, b) => b.ticks - a.ticks).slice(0, 3);
    return { used: this.used, limit: this.limit, denied: this.denied, hotspots,
      vectorCopies: this.vectorCopies, maxVectorLength: this.maxVectorLength, maxStringScalars: this.maxStringScalars };
  }
}

export function executeExamples(mod: Pick<Executable, "__slopExamples">, traceLimit?: number) {
  return mod.__slopExamples.map(({ module, label, run }) => {
    const source = module ? { module, label } : { label };
    const trace = traceLimit === undefined ? undefined : new FuelTrace(traceLimit);
    let result;
    try {
      result = { outcome: run(trace) ? "pass" : "false", failureCode: undefined };
    } catch (error) {
      result = runtimeFailure(error);
    }
    return { ...source, ...result, ...(trace && { fuel: trace.report() }) };
  });
}
