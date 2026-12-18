import type { RuntimeFailureCategory, RuntimeFailureCode } from "./diagnostics.js";

export interface Executable {
  slop: Record<string, (...args: unknown[]) => Promise<unknown>>;
  __slopProfile?: Record<string, (trace: InvocationTrace, args: unknown[]) => Promise<unknown>>;
  __slopExamples: { module?: string; label: string; run(trace?: FuelTrace): boolean }[];
}

export function runtimeFailure(error: unknown) {
  if (!(error instanceof Error) || error.name !== "SlopFailure") throw error;
  const failure = error as Error & { category: RuntimeFailureCategory; code: RuntimeFailureCode };
  return { outcome: failure.category, failureCode: failure.code };
}

export interface FuelLocation { file: string; line: number; column: number }
export interface Hotspot extends FuelLocation { ticks: number; vectorCopies: number; stack: FuelLocation[] }

// Only opt-in measurements supply a trace. Keep locations, not source text or values.
class FuelTrace {
  readonly stack: FuelLocation[] = [];
  protected readonly sites = new Map<string, Hotspot & { execution: number }>();
  private used = 0;
  private vectorCopies = 0;
  private maxVectorLength = 0;
  private maxStringScalars = 0;
  private denied?: FuelLocation & { ticks: number };

  constructor(private readonly limit: number) {}

  enter(location: FuelLocation) { this.stack.push(location); }

  charge(location: FuelLocation, ticks: number, remaining: number) {
    if (ticks > remaining) {
      this.denied = { ...location, ticks };
      return;
    }
    if (!ticks) return;
    this.used += ticks;
    const key = this.key(location);
    let site = this.sites.get(key);
    if (!site) {
      site = { ...location, ticks: 0, execution: 0, vectorCopies: 0, stack: this.stack.slice(-12) };
      this.sites.set(key, site);
    }
    site.ticks += ticks;
    return site;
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
    const hotspots = [...this.sites.values()].sort((a, b) => b.ticks - a.ticks).slice(0, 3)
      .map(({ execution, ...hotspot }) => hotspot);
    return { used: this.used, limit: this.limit, denied: this.denied, hotspots,
      vectorCopies: this.vectorCopies, maxVectorLength: this.maxVectorLength, maxStringScalars: this.maxStringScalars };
  }
}

// The generated profiling facade marks transitions without resetting the budget.
export class InvocationTrace extends FuelTrace {
  phase: "input" | "execution" | "output" = "input";
  readonly phases = { input: 0, execution: 0, output: 0 };
  private maxCallDepth = 0;

  override enter(location: FuelLocation) {
    super.enter(location);
    this.maxCallDepth = Math.max(this.maxCallDepth, this.stack.length);
  }

  override charge(location: FuelLocation, ticks: number, remaining: number) {
    const site = super.charge(location, ticks, remaining);
    if (!site) return;
    this.phases[this.phase] += ticks;
    if (this.phase === "execution") site.execution += ticks;
    return site;
  }

  // Compare all execution sites, not just the three hottest whole-call locations.
  // A site first visited on this call had zero cost on the preceding one.
  largestGrowth(previous: InvocationTrace) {
    let largest;
    for (const [key, site] of this.sites) {
      const prior = previous.sites.get(key);
      const previousExecution = prior?.execution ?? 0;
      const excess = site.execution - 2 * previousExecution;
      if (excess <= (largest?.excess ?? 0)) continue;
      const { file, line, column, execution, vectorCopies } = site;
      largest = { file, line, column, previousExecution, execution, excess,
        previousVectorCopies: prior?.vectorCopies ?? 0, vectorCopies };
    }
    return largest;
  }

  override report() {
    return { ...super.report(), phases: this.phases, maxCallDepth: this.maxCallDepth };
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
