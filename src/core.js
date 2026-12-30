/**
 * @import {
 *   EvaluatorOpts,
 *   ResolvedObject
 * } from "./eval/types.d.ts"
 */

import { declare, schema, type } from "./eval/directives.js";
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
export {
    BlockValue,
    FloatValue,
    fromPlain,
    isSensitive,
    readItem,
    readKey,
    shownText,
    toPlain,
    typeOf,
    unmark,
    writeValue,
} from "./eval/values.js";

/** What the type system needs, to spread into the `directives` option. */
export const allTypeDirectives = { type, schema, declare };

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
