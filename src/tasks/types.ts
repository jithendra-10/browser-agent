import type { z } from "zod";
import type { Catalog } from "../store/catalog.js";
import type { Order } from "../store/state.js";

export type TaskCategory = "price" | "stock" | "variants" | "promo" | "compare" | "checkout";

export type Step =
  /** Deterministic navigation to a store path. Never calls the model. */
  | { kind: "goto"; path: string }
  /**
   * One browser action, described by intent rather than by selector, so the same step
   * still makes sense after the site's markup changes.
   */
  | { kind: "act"; instruction: string }
  /** Schema-validated read of the current page, stored under `key`. */
  | { kind: "extract"; key: string; instruction: string; schema: z.ZodType };

/** Values the runtime substitutes into actions. The model only ever sees `%name%`. */
export type Variables = Record<string, { value: string; description: string }>;

export interface CheckContext {
  catalog: Catalog;
  /** Orders the store recorded for this run's email (empty for read-only tasks). */
  orders: Order[];
  email: string;
  /**
   * The non-secret values the agent was given to type (fullName, street, city, postalCode), so a
   * checker can tell an order with the right items but the city in the street field from a good one.
   */
  values?: Record<string, string>;
}

export interface CheckResult {
  pass: boolean;
  /** One line per expectation that failed; empty when the task passes. */
  problems: string[];
}

export interface Task {
  id: string;
  category: TaskCategory;
  /** What a person would ask for, in one sentence. */
  goal: string;
  steps: Step[];
  /** Placeholder names this task's steps use; the runner supplies the values. */
  variables?: string[];
  check(extracted: Record<string, unknown>, ctx: CheckContext): CheckResult;
}
