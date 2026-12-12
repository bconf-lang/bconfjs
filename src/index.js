/**
 * @import {DocumentNode} from "./ast/index.d.ts"
 * @import {
 *   EvaluatorOpts,
 *   ResolvedObject
 * } from "./eval/index.d.ts"
 * @import {ParserOpts} from "./parser/index.d.ts"
 */

import { evaluate as evaluateDocument, load as loadFile } from "./eval/index.js";
import { parseStrict } from "./parser/parser.js";

export { BconfError } from "./diagnostics/errors.js";

/**
 * @param {string} source
 * @param {ParserOpts} [opts]
 * @returns {DocumentNode}
 */
function parse(source, opts) {
    return parseStrict(source, { filename: opts?.filename });
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {DocumentNode} document
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function evaluate(document, opts) {
    return /** @type {T} */ (
        /** @type {unknown} */ ((await evaluateDocument(document, opts)).value)
    );
}

/**
 * @template {object} [T=ResolvedObject]
 * @param {string} specifier
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<T>}
 */
async function load(specifier, opts) {
    return /** @type {T} */ (/** @type {unknown} */ ((await loadFile(specifier, opts)).value));
}

export default Object.freeze({ parse, evaluate, load });
