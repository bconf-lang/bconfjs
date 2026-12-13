/**
 * @import {DocumentNode} from "./ast/index.d.ts"
 * @import {
 *   Evaluation,
 *   EvaluatorOpts,
 *   ResolvedObject
 * } from "./eval/index.d.ts"
 */

import { Evaluator } from "./eval/evaluator.js";
import { Parser } from "./parser/parser.js";

export { BconfError } from "./diagnostics/errors.js";

/**
 * @param {string} source
 * @param {{ filename?: string | URL | undefined }} [opts]
 * @returns {DocumentNode}
 */
function parse(source, opts) {
    return new Parser(source, { filename: opts?.filename }).parse().document;
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {DocumentNode} document
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function evaluate(document, opts) {
    /** @type {Evaluation<T>} */
    const { value } = await new Evaluator(opts).evaluate(document);
    return value;
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {string | URL} specifier
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function load(specifier, opts) {
    /** @type {Evaluation<T>} */
    const { value } = await new Evaluator(opts).load(specifier);
    return value;
}

export default Object.freeze({ parse, evaluate, load });
