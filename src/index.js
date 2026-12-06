/** @import {DocumentNode} from "./ast/nodes.d.ts" */

import { evaluate, load } from "./eval/evaluator.js";
import { parse as parseSource } from "./parser/parser.js";

export {
    BconfError,
    ErrorCode,
    EvaluationError,
    formatDiagnostic,
    LexError,
    ParseError,
} from "./diagnostics/errors.js";

/**
 * @param {string} source
 * @param {{ filename?: string | undefined }} [opts]
 * @returns {DocumentNode}
 */
function parse(source, opts) {
    return parseSource(source, { filename: opts?.filename }).document;
}

export default Object.freeze({ parse, evaluate, load });
