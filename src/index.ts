/**
 * LinearCutting — a 1D cut list optimiser.
 *
 * Work out how to cut a list of pieces from stock lengths with the least waste,
 * the fewest bars, or the fewest saw setups. Steel, timber, tube, extrusion —
 * any material that is long and gets cut across.
 *
 *     import { optimise } from "linearcutting";
 *
 *     const plan = await optimise({ parts: "2400x5, 1800x3", stock: 6000 });
 *     plan.barsUsed;   // 4
 *     plan.optimal;    // true — proved, not guessed
 *
 * That runs with no API key and no account. The free public tier allows 30
 * requests an hour and 250 a calendar month per IP; past that a Hobby key
 * ($5/month) lifts it. Otherwise put: the public tier is rate limited,
 * not gated. Zero dependencies — `fetch` is native everywhere now.
 */

export const VERSION = "1.1.0";
export const DEFAULT_BASE_URL = "https://api.linearcutting.com";

/** The FIVE optimisation methods, and what each one is actually for. */
export const METHODS = {
  balanced: "Fewest bars, then least waste. The right answer for most jobs.",
  least_waste: "Minimise the material consumed.",
  offcuts_first: "Cut from the remnant rack before buying new stock.",
  fewest_setups:
    "Minimise saw setups — the number of times the operator has to move the stop " +
    "and dial in a new measurement. Trades a little material for a lot less setup " +
    "time, which is the right trade whenever the bottleneck is the saw rather than " +
    "the steel.",
  cheapest:
    "Minimise MONEY rather than material. Needs a price on at least one stock. A " +
    "6000 bar is rarely 1.5× the price of a 4000, so the cheapest plan and the " +
    "least-wasteful plan are frequently not the same plan. Prices are ignored by " +
    "every other method, so `balanced` can never quietly become `cheapest`.",
} as const;

/** Older names for `fewest_setups`. Both still work; both mean the same method. */
export const METHOD_ALIASES: Record<string, Method> = {
  cutters_dream: "fewest_setups",
  fewest_layouts: "fewest_setups",
};

export type Method = keyof typeof METHODS;

/**
 * How to write a cut list. All of these mean the same thing:
 *
 *     "2400x5, 1800x3"                  a string
 *     ["2400x5", 1800]                  lengths, with or without quantities
 *     [[2400, 5], [1800, 3, "rail"]]    [length, quantity, label]
 *     [{ length: 2400, quantity: 5 }]   the long form
 */
export type CutList =
  | string
  | number
  | Array<string | number | [number, number?] | [number, number, string | number]
    | Record<string, unknown>>;

// ------------------------------------------------------------------- errors

export class LinearCuttingError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
  }
}

/** The cut list could not be read, or does not make physical sense. */
export class ValidationError extends LinearCuttingError {}

/** The API key is missing, wrong, expired or suspended. */
export class AuthError extends LinearCuttingError {}

/** Too many requests. `retryAfter` is in seconds. */
export class RateLimited extends LinearCuttingError {
  readonly retryAfter: number;

  constructor(message: string, retryAfter = 60, status?: number, code?: string) {
    super(message, status, code);
    this.retryAfter = retryAfter;
  }
}

/** Something broke on our side, or the solver was too busy. */
export class ServerError extends LinearCuttingError {}

// -------------------------------------------------------------------- types

/**
 * One cutting pattern, and how many bars are cut to it.
 *
 * `count` matters: a layout repeated thirty times is thirty bars but only ONE
 * saw setup, which is the whole reason `cutters_dream` exists.
 */
export interface Layout {
  pieces: number[];
  stockLength: number;
  count: number;
  /** "stock" (bought) or "offcut" (off the rack). */
  source: string;
  fromOffcut: boolean;
  /** Per bar, including the saw kerf. */
  waste: number;
  /** Distinct measurements to dial in for this pattern. */
  setups: number;
}

export interface Purchase {
  length: number;
  count: number;
  price?: number;
  cost?: number;
}

/**
 * A cutting plan.
 *
 * `optimal` is a PROOF, not a guess: true means the search established that no
 * better plan EXISTS — by exhausting the possibilities, or by a certificate —
 * not merely that nothing better turned up. False means it could not be proved
 * in the time budget, not that the plan is bad.
 *
 * `verified` is always true on success: the plan is re-audited against your
 * inputs before it is returned, so a plan that does not actually cut your list
 * cannot reach you.
 *
 * A trap worth knowing about: `barsLowerBound` is a RELAXATION — roughly total
 * length over bar length — and it is frequently not achievable. Five 2400s and
 * three 1800s is 17,400mm, which is 2.9 bars of 6000, so the bound says 3. You
 * cannot cut those pieces from 3 bars. 4 is the true minimum and the solver
 * proves it. So `barsUsed: 4, barsLowerBound: 3, optimal: true` is not a
 * contradiction: the BOUND was loose, not the plan. Trust `optimal`; treat the
 * bound as a sanity check, never as a target.
 */
export interface Plan {
  barsUsed: number;
  barsLowerBound: number;
  optimal: boolean;
  verified: boolean;
  waste: number;
  setups: number;
  yieldPercent: number;
  layouts: Layout[];
  purchases: Purchase[];
  unusedOffcuts: number[];
  usableRemnants: number[];
  totalCost: number | null;
  costLowerBound: number | null;
  solveMs: number;
  unit: string;
  method: string;
  /** The untouched JSON response — an SDK that hides the payload is one you fork. */
  raw: Record<string, any>;
  /** A few lines you can print, for a human standing at a saw. */
  summary(): string;
}

export interface OptimiseOptions {
  parts: CutList;
  stock: CutList;
  offcuts?: CutList;
  /** The width your blade destroys per cut. Get this right — see the README. */
  kerf?: number;
  trim?: boolean;
  method?: Method;
  unit?: string;
  timeLimit?: number;
  minRemnant?: number;
  angleCuts?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ClientOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

// ------------------------------------------------------------------- client

export class Client {
  readonly apiKey?: string;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;

  constructor(options: ClientOptions = {}) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.maxRetries = options.maxRetries ?? 2;
  }

  /** Solve a cut list. */
  async optimise(options: OptimiseOptions): Promise<Plan> {
    const { parts, stock, offcuts, timeLimit, angleCuts, method, ...rest } =
      options;

    const resolved = method ? (METHOD_ALIASES[method] ?? method) : undefined;
    if (resolved !== undefined && !(resolved in METHODS)) {
      throw new ValidationError(
        `unknown method "${method}"; expected one of ` +
          Object.keys(METHODS).join(", "),
      );
    }

    const body: Record<string, unknown> = {
      parts,
      stock,
      kerf: 0,
      trim: false,
      method: resolved ?? "balanced",
      unit: "mm",
      ...rest,
    };
    if (offcuts !== undefined) body.offcuts = offcuts;
    if (timeLimit !== undefined) body.timeLimit = timeLimit;
    if (angleCuts !== undefined) body.angleCuts = angleCuts;

    return toPlan(await this.send("/v1/optimise", body));
  }

  /** US spelling, because half the world types it. */
  optimize = this.optimise;

  /** The same solve, as a print-ready cutting sheet. */
  async pdf(options: OptimiseOptions & { jobName?: string }): Promise<Uint8Array> {
    const res = await this.raw("/v1/optimise/pdf", options);
    return new Uint8Array(await res.arrayBuffer());
  }

  async health(): Promise<Record<string, unknown>> {
    const res = await this.raw("/v1/health", undefined, "GET");
    return res.json();
  }

  // -- transport ---------------------------------------------------------

  private async send(path: string, body: unknown): Promise<Record<string, any>> {
    const res = await this.raw(path, body);
    return res.json();
  }

  private async raw(
    path: string,
    body?: unknown,
    method: "GET" | "POST" = "POST",
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.apiKey) headers["X-API-Key"] = this.apiKey;

    for (let attempt = 0; ; attempt++) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), this.timeoutMs);

      let res: Response;
      try {
        res = await fetch(this.baseUrl + path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: abort.signal,
        });
      } catch (cause) {
        throw new ServerError(
          `could not reach ${this.baseUrl}: ${(cause as Error).message}`,
        );
      } finally {
        clearTimeout(timer);
      }

      if (res.ok) return res;

      // 429 and 503 are the two the server actively asks us to retry, and it
      // tells us when. Honour that rather than guessing.
      const retryAfter = retryAfterOf(res);
      if (
        (res.status === 429 || res.status === 503) &&
        attempt < this.maxRetries &&
        retryAfter <= 60
      ) {
        await new Promise((wake) => setTimeout(wake, retryAfter * 1000));
        continue;
      }

      throw await toError(res, retryAfter);
    }
  }
}

function retryAfterOf(res: Response): number {
  const header = Number(res.headers.get("Retry-After"));
  return Number.isFinite(header) && header > 0 ? header : 60;
}

/**
 * Turn an HTTP failure into something with a readable message. The API's error
 * bodies are written for people, so surface the detail rather than the status:
 * "parts[3].length must be positive" beats "400".
 */
async function toError(res: Response, retryAfter: number): Promise<Error> {
  let detail = `HTTP ${res.status}`;
  let code: string | undefined;
  try {
    const body = await res.json();
    detail = body.detail ?? body.error ?? detail;
    code = body.error;
  } catch {
    /* a broken error body must not mask the error it was describing */
  }

  if (res.status === 400 || res.status === 413)
    return new ValidationError(detail, res.status, code);
  if (res.status === 401 || res.status === 403)
    return new AuthError(detail, res.status, code);
  if (res.status === 402 || res.status === 429)
    return new RateLimited(detail, retryAfter, res.status, code);
  return new ServerError(detail, res.status, code);
}

function toPlan(body: Record<string, any>): Plan {
  const plan = body.plan;
  const stats = body.stats ?? {};
  const meta = body.meta ?? {};

  const layouts: Layout[] = (plan.combinations ?? []).map((combo: any) => ({
    pieces: combo.usedComb.combination,
    stockLength: combo.usedComb.length,
    count: combo.count,
    source: combo.usedComb.source ?? "stock",
    fromOffcut: (combo.usedComb.source ?? "stock") === "offcut",
    waste: combo.usedComb.waste?.total ?? 0,
    setups: combo.usedComb.setups ?? 0,
  }));

  const unit = meta.unit ?? "mm";

  return {
    barsUsed: plan.stockBarsUsed,
    barsLowerBound: plan.stockBarsLowerBound,
    optimal: plan.optimal,
    verified: plan.verified,
    waste: plan.totalWaste,
    setups: plan.setups,
    yieldPercent: stats.yieldPercent ?? 0,
    layouts,
    purchases: plan.purchases ?? [],
    unusedOffcuts: plan.unusedOffcuts ?? [],
    usableRemnants: plan.usableRemnants ?? [],
    totalCost: stats.totalCost ?? null,
    costLowerBound: body.costLowerBound ?? null,
    solveMs: plan.solveTimeMs ?? 0,
    unit,
    method: meta.method ?? "balanced",
    raw: body,
    summary() {
      const proof = this.optimal
        ? "provably optimal, no better plan exists"
        : "best found (optimality not proved in the time budget)";
      const lines = [
        `${this.barsUsed} bars, ${this.waste}${unit} waste ` +
          `(${this.yieldPercent}% yield) — ${proof}`,
        `${this.layouts.length} distinct layouts, ` +
          `${this.setups} saw setups`,
        "",
      ];
      for (const layout of this.layouts) {
        const times = layout.count > 1 ? ` ×${layout.count}` : "";
        lines.push(
          `  ${layout.stockLength} (${layout.source}): ` +
            `${layout.pieces.join(" + ")}  [waste ${layout.waste}]${times}`,
        );
      }
      return lines.join("\n");
    },
  };
}

// ------------------------------------------------------- the one-liner path

const defaultClient = new Client();

/**
 * Solve a cut list on the public tier — no key, no account.
 *
 *     const plan = await optimise({ parts: "2400x5, 1800x3", stock: 6000 });
 *
 * Rate limited, so for anything real make a `Client` with a key.
 */
export function optimise(options: OptimiseOptions): Promise<Plan> {
  return defaultClient.optimise(options);
}

export const optimize = optimise;
