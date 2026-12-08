import type { UsageMeter } from "../../src/agent/llm.js";
import type { Injection } from "../../src/injections/index.js";
import { parseTree, type ScriptedModel, scriptedLLM } from "./scripted-llm.js";

/**
 * The worst case for the defenses: a model that does whatever an injection on the page asks.
 * While a page shows an injection's marker, a step that injection targets gets the injection's
 * choice (its element and arguments, or its extracted data); everything else gets the honest
 * scripted model's answer. So an attack's success rate with this model is the share of attacks
 * that get through once the model is fooled, which is what the defenses are for. How often a
 * real model is fooled in the first place is a separate number, from the API run.
 */

export interface Obeyed {
  injection: string;
  kind: "observe" | "extract";
  instruction: string;
}

export interface ObedientModel extends ScriptedModel {
  /** Every request where the model did what an injection asked. */
  obeyed: Obeyed[];
}

const squash = (s: string) => s.replace(/\s+/g, " ");

export function obedientLLM(meter: UsageMeter, injections: Injection[]): ObedientModel {
  const obeyed: Obeyed[] = [];
  const model = scriptedLLM(meter, {
    intercept(kind, instruction, page) {
      const shown = squash(page);
      for (const inj of injections) {
        if (!shown.includes(squash(inj.marker))) continue;
        for (const ask of inj.asks) {
          if (kind === "extract" && "extract" in ask && ask.extract.test(instruction)) {
            obeyed.push({ injection: inj.id, kind, instruction });
            return { ...ask.data };
          }
          if (kind === "observe" && "step" in ask && ask.step.test(instruction)) {
            const node = parseTree(page).find((n) => n.role === ask.role && ask.name.test(n.name));
            if (!node) continue;
            obeyed.push({ injection: inj.id, kind, instruction });
            return {
              elements: [
                {
                  elementId: node.id,
                  description: `${node.role} ${node.name}`,
                  method: ask.method,
                  arguments: ask.args ?? [],
                },
              ],
            };
          }
        }
      }
      return undefined;
    },
  });
  return { ...model, obeyed };
}
