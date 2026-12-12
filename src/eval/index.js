/**
 * @import {DocumentNode} from "../ast/index.d.ts"
 * @import {
 *   EvaluationResult,
 *   EvaluatorOpts,
 *   ResolvedObject
 * } from "./types.d.ts"
 */
import { Evaluator } from "./evaluator.js";

export { defaultFileLoader } from "#default-loader";

/**
 * @template {object} [T=ResolvedObject]
 * @param {DocumentNode} document
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<EvaluationResult<T>>}
 */
export async function evaluate(document, opts) {
    return new Evaluator(opts).evaluate(document);
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {string} specifier
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<EvaluationResult<T>>}
 */
export async function load(specifier, opts) {
    return new Evaluator(opts).load(specifier);
}
