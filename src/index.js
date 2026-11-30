/** @import {DocumentNode} from "./types/ast.js" */

import { evaluate, load } from "./evaluator.js";
import { parse as parseSource } from "./parser.js";

export {
    BconfError,
    ErrorCode,
    EvaluationError,
    formatDiagnostic,
    LexError,
    ParseError,
} from "./errors.js";

/**
 * @param {string} source
 * @param {{ filename?: string | undefined }} [opts]
 * @returns {DocumentNode}
 */
function parse(source, opts) {
    return parseSource(source, { filename: opts?.filename }).document;
}

export default Object.freeze({ parse, evaluate, load });
