/**
 * @import {DocumentNode} from "./ast/index.d.ts"
 * @import {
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
    return new Parser(source, { filename: opts?.filename }).parseDocument();
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {DocumentNode} document
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function evaluate(document, opts) {
    return new Evaluator(opts).evaluate(document);
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {string | URL} specifier
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function load(specifier, opts) {
    return new Evaluator(opts).load(specifier);
}

export default Object.freeze({ parse, evaluate, load });
