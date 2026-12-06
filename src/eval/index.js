/**
 * @import {DocumentNode} from "../ast/index.d.ts"
 * @import {ResolvedValue} from "./types.d.ts"
 * @import {EvaluatorOpts} from "./types.d.ts"
 */
import { Evaluator } from "./evaluator.js";

export { builtinDirectives, builtinModifiers } from "./builtins.js";
export { defaultFileLoader } from "#default-loader";

/**
 * @param {DocumentNode} document
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<ResolvedValue>}
 */
export async function evaluate(document, opts) {
    return new Evaluator(opts).evaluate(document);
}

/**
 * @template {Record<string, unknown>} T
 * @param {string} specifier
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
export async function load(specifier, opts) {
    return new Evaluator(opts).load(specifier);
}

export { Evaluator };
