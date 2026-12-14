/**
 * @import {
 *   EvaluatorOpts,
 *   ResolvedObject
 * } from "./eval/index.d.ts"
 * @import {DocumentNode} from "./parser/ast.d.ts"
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
    const { result } = await new Evaluator(opts).evaluate(document);
    return result;
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {string | URL} specifier
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function load(specifier, opts) {
    const { result } = await new Evaluator(opts).load(specifier);
    return result;
}

export default Object.freeze({ parse, evaluate, load });
