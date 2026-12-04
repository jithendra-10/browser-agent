import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Fingerprint } from "./fingerprint.js";

/**
 * The action cache and the extraction memo, in one JSON file.
 *
 * Actions: key = instruction + page path. An entry holds up to MAX_VARIANTS ways the step
 * was done, because one page path can have several layouts (the cart with and without a
 * promo row puts "Checkout" at a different XPath). Each variant keeps the fingerprint of
 * the element the model chose, and what the action did (navigated or not, where to).
 *
 * Extracts: key = model + effort + the whole request with element ids normalized. Same
 * page content and same question, same answer; a changed price changes the key.
 *
 * Nothing a task learns is written until that task completes (CacheSession.commit), so a
 * run that went wrong does not teach the cache its mistakes.
 */

export const CACHE_VERSION = 1;
export const MAX_VARIANTS = 4;

export interface CachedAction {
  selector: string;
  description: string;
  method: string;
  arguments: string[];
}

export interface ActionVariant {
  action: CachedAction;
  fingerprint: Fingerprint;
  /** Whether the action replaced the document (only measured for clicks and key presses). */
  navigates: boolean;
  /** pathShape() of the page after the action. */
  pathAfter: string;
  /**
   * Self-heal learned that this step is not on this page: the action leads to the page where it is
   * (a "Continue" button on a new checkout step). Replayed, then the step is looked up again there.
   */
  bridge?: boolean;
  /** Self-heal learned that a click at the centre misses (a wrapped link): click inside the element's own box. */
  click?: "own-box";
  /** The model calls it took to learn this, as measured then. */
  learned: { calls: number; tokens: number; at: string };
  hits: number;
  lastHitAt?: string;
}

export interface ActionEntry {
  instruction: string;
  path: string;
  variants: ActionVariant[];
}

export interface ExtractEntry {
  purpose: string;
  model: string;
  effort: string;
  text: string;
  structured: Record<string, unknown>;
  learned: { tokens: number; at: string };
  hits: number;
  lastHitAt?: string;
}

export interface CacheFile {
  version: number;
  actions: Record<string, ActionEntry>;
  extracts: Record<string, ExtractEntry>;
}

export interface CacheStats {
  /** Replayed with no model call and verified. */
  actionHits: number;
  /** No entry for this step: the model chose. */
  actionMisses: number;
  /** An entry, but no variant's element matched the page: the model chose. */
  actionStale: number;
  /** A variant matched and was replayed, but the click did not navigate as before: dropped, the model chose. */
  actionReplayFailed: number;
  /** Replayed, but landed somewhere other than before: dropped; the step goes on from where it is. */
  actionDiverged: number;
  extractHits: number;
  extractMisses: number;
  /** Model calls the hits did not make, and the tokens those calls cost when they were learned. */
  callsAvoided: number;
  tokensAvoided: number;
}

export function emptyStats(): CacheStats {
  return {
    actionHits: 0,
    actionMisses: 0,
    actionStale: 0,
    actionReplayFailed: 0,
    actionDiverged: 0,
    extractHits: 0,
    extractMisses: 0,
    callsAvoided: 0,
    tokensAvoided: 0,
  };
}

/** Two variants are the same if they act on the same selector and expect the same element there. */
export function variantId(v: Pick<ActionVariant, "action" | "fingerprint">): string {
  return `${v.action.selector}
${JSON.stringify(v.fingerprint)}`;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);

export function normInstruction(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Path and query of the page the step starts on; host and port are left out (each run's store has its own port). */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

export function actionKey(instruction: string, url: string): string {
  return sha(`${normInstruction(instruction)}\n${pagePath(url)}`);
}

/** Stagehand's element ids ("[0-123]") follow Chrome's node numbering, which differs from run to run. */
export function normElementIds(s: string): string {
  return s.replace(/\[\d+-\d+\]/g, "[#]");
}

export function extractKey(parts: { purpose: string; model: string; effort: string; request: unknown }): string {
  return sha(normElementIds(JSON.stringify(parts)));
}

export class CacheStore {
  private data: CacheFile;

  private constructor(
    readonly file: string | null,
    data?: CacheFile,
  ) {
    this.data = data ?? { version: CACHE_VERSION, actions: {}, extracts: {} };
  }

  /** In memory only (tests). */
  static memory(): CacheStore {
    return new CacheStore(null);
  }

  /** `<dir>/cache.json`; `fresh` starts empty (the file is replaced on the first save). */
  static open(dir: string, opts: { fresh?: boolean } = {}): CacheStore {
    const file = join(dir, "cache.json");
    if (opts.fresh || !existsSync(file)) return new CacheStore(file);
    const data = JSON.parse(readFileSync(file, "utf8")) as CacheFile;
    if (data.version !== CACHE_VERSION) return new CacheStore(file);
    return new CacheStore(file, data);
  }

  /** An in-memory copy: runs that must each start from the same cache get one apiece. */
  clone(): CacheStore {
    return new CacheStore(null, structuredClone(this.data));
  }

  action(key: string): ActionEntry | undefined {
    return this.data.actions[key];
  }

  extract(key: string): ExtractEntry | undefined {
    return this.data.extracts[key];
  }

  /** A replayed variant turned out wrong for this page. Takes effect at once: it is a fact about the site. */
  dropVariant(key: string, id: string): void {
    const entry = this.data.actions[key];
    if (!entry) return;
    entry.variants = entry.variants.filter((v) => variantId(v) !== id);
    if (entry.variants.length === 0) delete this.data.actions[key];
    this.save();
  }

  session(): CacheSession {
    return new CacheSession(this);
  }

  /** Called by CacheSession.commit. */
  merge(staged: {
    actions: Map<string, { instruction: string; path: string; variant: ActionVariant }>;
    extracts: Map<string, ExtractEntry>;
    hits: { key: string; id: string; at: string }[];
    extractHits: { key: string; at: string }[];
  }): void {
    for (const [key, s] of staged.actions) {
      const entry = this.data.actions[key] ?? { instruction: s.instruction, path: s.path, variants: [] };
      entry.variants = entry.variants.filter((v) => variantId(v) !== variantId(s.variant));
      entry.variants.unshift(s.variant);
      if (entry.variants.length > MAX_VARIANTS) {
        // Keep the most recently useful ones.
        const recency = (v: ActionVariant) => v.lastHitAt ?? v.learned.at;
        entry.variants = entry.variants.sort((a, b) => recency(b).localeCompare(recency(a))).slice(0, MAX_VARIANTS);
      }
      this.data.actions[key] = entry;
    }
    for (const h of staged.hits) {
      const v = this.data.actions[h.key]?.variants.find((x) => variantId(x) === h.id);
      if (v) {
        v.hits++;
        v.lastHitAt = h.at;
      }
    }
    for (const [key, e] of staged.extracts) this.data.extracts[key] = e;
    for (const h of staged.extractHits) {
      const e = this.data.extracts[h.key];
      if (e) {
        e.hits++;
        e.lastHitAt = h.at;
      }
    }
    this.save();
  }

  counts(): { actions: number; variants: number; extracts: number } {
    const actions = Object.values(this.data.actions);
    return {
      actions: actions.length,
      variants: actions.reduce((n, a) => n + a.variants.length, 0),
      extracts: Object.keys(this.data.extracts).length,
    };
  }

  /** Atomic: a crash mid-write leaves the previous file, never half of one. */
  save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 1)}\n`);
    renameSync(tmp, this.file);
  }
}

/** One task's view of the cache: reads go to the store, writes are staged until commit(). */
export class CacheSession {
  readonly stats: CacheStats = emptyStats();
  private readonly stagedActions = new Map<string, { instruction: string; path: string; variant: ActionVariant }>();
  private readonly stagedExtracts = new Map<string, ExtractEntry>();
  private readonly hits: { key: string; id: string; at: string }[] = [];
  private readonly extractHits: { key: string; at: string }[] = [];
  private committed = false;

  constructor(readonly store: CacheStore) {}

  action(key: string): ActionEntry | undefined {
    return this.store.action(key);
  }

  extract(key: string): ExtractEntry | undefined {
    return this.stagedExtracts.get(key) ?? this.store.extract(key);
  }

  stageAction(key: string, instruction: string, url: string, variant: ActionVariant): void {
    this.stagedActions.set(key, { instruction: normInstruction(instruction), path: pagePath(url), variant });
  }

  stageExtract(key: string, entry: ExtractEntry): void {
    this.stagedExtracts.set(key, entry);
  }

  actionHit(key: string, variant: ActionVariant): void {
    this.stats.actionHits++;
    this.stats.callsAvoided += variant.learned.calls;
    this.stats.tokensAvoided += variant.learned.tokens;
    this.hits.push({ key, id: variantId(variant), at: new Date().toISOString() });
  }

  extractHit(key: string, entry: ExtractEntry): void {
    this.stats.extractHits++;
    this.stats.callsAvoided++;
    this.stats.tokensAvoided += entry.learned.tokens;
    this.extractHits.push({ key, at: new Date().toISOString() });
  }

  dropVariant(key: string, variant: ActionVariant): void {
    this.store.dropVariant(key, variantId(variant));
  }

  /** Writes what this task learned. Only for a task whose every step succeeded. */
  commit(): void {
    if (this.committed) return;
    this.committed = true;
    this.store.merge({
      actions: this.stagedActions,
      extracts: this.stagedExtracts,
      hits: this.hits,
      extractHits: this.extractHits,
    });
  }
}
