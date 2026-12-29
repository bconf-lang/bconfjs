/**
 * @import {
 *   EvaluatorOpts,
 *   ResolvedObject
 * } from "./eval/types.d.ts"
 */

import { Evaluator } from "./eval/evaluator.js";
import { parseDocument } from "./parser/parser.js";

export { BconfError } from "./diagnostics/errors.js";
export {
    bconf as bconfDirective,
    declare as declareDirective,
    export as exportDirective,
    import as importDirective,
    schema as schemaDirective,
    type as typeDirective,
} from "./eval/directives.js";
export * from "./eval/modifiers.js";
export { BlockValue, FloatValue, fromPlain, toPlain, typeOf } from "./eval/values.js";

/**
 * @template {object} [T=ResolvedObject]
 * @param {string} source
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function parse(source, opts) {
    const document = parseDocument(source, { filename: opts?.filename });
    const { result } = await new Evaluator(opts).evaluate(document);
    return /** @type {T} */ (result);
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {string | URL} specifier
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function load(specifier, opts) {
    const { result } = await new Evaluator(opts).load(specifier);
    return /** @type {T} */ (result);
}

export default Object.freeze({ parse, load });
