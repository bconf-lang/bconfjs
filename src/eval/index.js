/**
 * @import {DocumentNode} from "../ast/nodes.d.ts"
 * @import {ResolvedValue} from "../types/evaluation.js"
 * @import {EvaluatorOpts} from "../types/options.js"
 */
import { Evaluator } from "./evaluator.js";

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
